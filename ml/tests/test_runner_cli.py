"""RIKDP-261: código de salida y reporte de los runners de paridad con el modelo real.

`browser_model_parity.run` y `pt1_inference.measure` necesitan TensorFlow, el
checkpoint y Chromium; se ejercitan en pt1-parity.yml. Aquí se prueba lo que el
CI decide con su resultado: 0 = aprobado, 1 = rechazado, 2 = evaluación incompleta
con un reporte que lo dice, sin depender de TensorFlow.
"""

import hashlib
import json
import sys

import pytest
from ml import browser_model_parity, pt1_inference


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def parity_args(tmp_path, output):
    return [
        "browser_model_parity",
        "--model",
        str(tmp_path / "best.keras"),
        "--export",
        str(tmp_path / "export"),
        "--golden",
        str(tmp_path / "golden"),
        "--source-gate",
        str(tmp_path / "gate.json"),
        "--output",
        str(output),
    ]


@pytest.mark.parametrize("code", [0, 1])
def test_browser_parity_returns_the_run_result(tmp_path, monkeypatch, code):
    seen = []
    monkeypatch.setattr(browser_model_parity, "run", lambda args: seen.append(args.backend) or code)
    monkeypatch.setattr(sys, "argv", parity_args(tmp_path, tmp_path / "out.json"))
    assert browser_model_parity.main() == code
    assert seen == ["wasm"]


def test_browser_parity_failure_is_reported_as_incomplete(tmp_path, monkeypatch, capsys):
    def boom(args):
        raise ValueError("Exportación modificada: web/model.json")

    output = tmp_path / "reportes" / "paridad.json"
    monkeypatch.setattr(browser_model_parity, "run", boom)
    monkeypatch.setattr(sys, "argv", [*parity_args(tmp_path, output), "--backend", "webgl"])
    assert browser_model_parity.main() == 2
    assert read(output) == {"passed": False, "status": "incomplete", "error": "Exportación modificada: web/model.json"}
    assert "Paridad incompleta" in capsys.readouterr().out


def test_browser_parity_rejects_an_unknown_backend(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", [*parity_args(tmp_path, tmp_path / "out.json"), "--backend", "cpu"])
    with pytest.raises(SystemExit):
        browser_model_parity.main()


def test_browser_parity_hashes_files(tmp_path):
    path = tmp_path / "pesos.bin"
    path.write_bytes(b"rikuydeep")
    assert browser_model_parity.sha256(path) == hashlib.sha256(b"rikuydeep").hexdigest()


def pt1_args(tmp_path, output):
    return [
        "pt1_inference",
        "--run",
        str(tmp_path / "run"),
        "--export",
        str(tmp_path / "export"),
        "--source-report",
        str(tmp_path / "source.json"),
        "--output",
        str(output),
    ]


@pytest.mark.parametrize(("passed", "code"), [(True, 0), (False, 1)])
def test_pt1_inference_exit_code_follows_the_report(tmp_path, monkeypatch, passed, code):
    output = tmp_path / "pt1.json"
    calls = []

    def measure(config, run, export, web, source_report):
        calls.append((config, web))
        return {"passed": passed, "parity_failures": [] if passed else ["probabilidad"]}

    monkeypatch.setattr(pt1_inference, "measure", measure)
    monkeypatch.setattr(sys, "argv", pt1_args(tmp_path, output))
    assert pt1_inference.main() == code
    assert read(output)["passed"] is passed
    assert calls == [("ml/regression-config.json", "apps/web")]


def test_pt1_inference_failure_is_reported_as_incomplete(tmp_path, monkeypatch):
    def boom(*args):
        raise ValueError("La exportación pertenece a otra corrida.")

    output = tmp_path / "pt1.json"
    monkeypatch.setattr(pt1_inference, "measure", boom)
    monkeypatch.setattr(sys, "argv", pt1_args(tmp_path, output))
    assert pt1_inference.main() == 2
    assert read(output) == {
        "passed": False,
        "status": "incomplete",
        "error": "La exportación pertenece a otra corrida.",
    }


def test_pt1_inference_server_is_quiet():
    handler = pt1_inference.QuietHandler.__new__(pt1_inference.QuietHandler)
    assert handler.log_message("%s", "GET /model.json") is None
