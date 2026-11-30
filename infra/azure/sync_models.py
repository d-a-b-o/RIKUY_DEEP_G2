"""Replica versiones publicadas de TF.js a Blob Storage y activa el manifiesto al final."""

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

from ml.publication import validate_model_catalog


def fetch(url):
    request = Request(url, headers={
        "Cache-Control": "no-cache",
        "User-Agent": "RikuyDeep-Azure-Pilot/1.0",
    })
    with urlopen(request, timeout=60) as response:
        if urlsplit(response.url).netloc != urlsplit(url).netloc:
            raise ValueError("El origen redirigió a otro servidor.")
        return response.read(), response.headers.get("ETag")


def blob_path(name):
    if not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)*", name, re.ASCII) or any(
        part in {".", ".."} for part in name.split("/")
    ):
        raise ValueError(f"Ruta de modelo inválida: {name}")
    return name


def upload(account, file, key, cache, conditions):
    subprocess.run(
        ["az", "storage", "blob", "upload", "--auth-mode", "login", "--account-name", account,
         "--container-name", "models", "--file", str(file), "--name", key,
         "--content-type", "application/json" if key.endswith(".json") else "application/octet-stream",
         "--content-cache-control", cache, "--only-show-errors", "--output", "none", *conditions],
        check=True,
    )


def optional_fetch(url):
    try:
        return fetch(url)
    except HTTPError as error:
        if error.code != 404:
            raise
        return None, None


def source_version(source, selected):
    if urlsplit(source).scheme != "https":
        raise ValueError("MODEL_SOURCE_URL debe usar HTTPS.")
    try:
        catalog = json.loads(fetch(source)[0])
    except HTTPError as error:
        host = urlsplit(source).hostname
        raise RuntimeError(f"MODEL_SOURCE_URL en {host} devolvió HTTP {error.code}. "
                           "Comprueba que el manifiesto sea legible desde el agente de Azure.") from None
    validate_model_catalog(catalog)
    active_version = selected or catalog["activeVersion"]
    version = next((item for item in catalog["versions"] if item["version"] == active_version), None)
    if version is None:
        raise ValueError("La versión solicitada no está en el catálogo publicado.")
    return version


def sync(source, destination, account, selected):
    if urlsplit(destination).scheme != "https":
        raise ValueError("El destino debe usar HTTPS.")
    version = source_version(source, selected)
    active_version = version["version"]
    current, etag = optional_fetch(destination)
    if current is not None and not etag:
        raise ValueError("El manifiesto existente no tiene ETag.")
    previous = json.loads(current) if current is not None else None
    if previous:
        validate_model_catalog(previous)
    versions = {item["version"]: item for item in previous["versions"]} if previous else {}

    graph_url = urljoin(source, blob_path(version["modelPath"]))
    graph_bytes = fetch(graph_url)[0]
    digest = hashlib.sha256(graph_bytes).hexdigest()
    if version.get("modelSha256", digest) != digest:
        raise ValueError("El hash de model.json no coincide con el manifiesto publicado.")
    graph = json.loads(graph_bytes)
    shards = {blob_path(name) for group in graph["weightsManifest"] for name in group["paths"]}
    if graph["format"] != "graph-model" or not shards or "model.json" in shards:
        raise ValueError("Exportación TF.js inválida.")

    with tempfile.TemporaryDirectory() as directory:
        file = Path(directory) / "blob"
        for name in ["model.json", *sorted(shards)]:
            body = graph_bytes if name == "model.json" else fetch(urljoin(graph_url, name))[0]
            key = f"{active_version}/{name}"
            target = urljoin(destination, key)
            existing, _ = optional_fetch(target)
            if existing is None:
                file.write_bytes(body)
                upload(account, file, key, "public, max-age=31536000, immutable", ["--if-none-match", "*"])
                existing, _ = fetch(target)
            if existing != body:
                raise ValueError(f"El blob inmutable {key} contiene otros bytes.")
        entry = {**version, "modelPath": f"{active_version}/model.json", "modelSha256": digest}
        if active_version in versions and versions[active_version] != entry:
            raise ValueError("Los metadatos de la versión existente son distintos.")
        versions[active_version] = entry
        result = {"schemaVersion": 1, "activeVersion": active_version, "versions": list(versions.values())}
        validate_model_catalog(result)
        if result != previous:
            file.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
            conditions = ["--if-match", etag] if etag else ["--if-none-match", "*"]
            upload(account, file, "manifest.json", "no-store", [*conditions, "--overwrite", "true"])
            if json.loads(fetch(destination)[0]) != result:
                raise RuntimeError("La lectura pública no coincide con el manifiesto activado.")
        print(f"TensorFlow.js {active_version} disponible en Azure Blob Storage.")


if __name__ == "__main__":
    source = os.environ["MODEL_SOURCE_URL"]
    selected = os.getenv("PILOT_MODEL_VERSION")
    if sys.argv[1:] == ["--check-source"]:
        version = source_version(source, selected)
        print(f"Manifiesto TF.js accesible. Versión seleccionada: {version['version']}.")
    elif len(sys.argv) == 1:
        sync(source, os.environ["MANIFEST_URL"], os.environ["STORAGE_NAME"], selected)
    else:
        sys.exit("Uso: python -m infra.azure.sync_models [--check-source]")
