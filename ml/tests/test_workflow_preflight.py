"""RIKDP-261: el plan de entrenamiento se valida completo antes de descargar o entrenar."""

import importlib.util

import pytest
from ml import workflow
from ml.workflow import Config, load_manifest, preflight


@pytest.fixture
def config(tmp_path):
    (tmp_path / "ml").mkdir()
    (tmp_path / "ml/preprocessing.py").touch()
    return Config(tmp_path)


@pytest.fixture
def installed(monkeypatch):
    """Simula que todas las dependencias opcionales están instaladas."""
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: object())


def test_root_must_be_the_repository(tmp_path):
    with pytest.raises(ValueError, match="root"):
        Config(tmp_path)


@pytest.mark.parametrize(
    "bad",
    [
        {"epochs": 0},
        {"hpo_epochs": 0},
        {"head_epochs": 0},
        {"head_learning_rate": 0},
        {"target_recall": 0},
        {"target_recall": 1.5},
    ],
)
def test_bad_hyperparameters_are_rejected(config, bad):
    with pytest.raises(ValueError):
        Config(config.root, **bad)


def test_missing_dependencies_are_listed_before_anything_runs(config, monkeypatch):
    missing = {"tensorflow", "pandas"}
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: None if name in missing else object())
    with pytest.raises(RuntimeError, match="pandas, tensorflow"):
        preflight(config, {"download": True, "eda": True, "cnn": True})


def test_download_asks_for_kagglehub_only_without_local_data(config, monkeypatch):
    asked = []
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: asked.append(name) or object())
    preflight(config, {"download": True})
    assert "kagglehub" in asked
    config.raw.mkdir(parents=True)
    asked.clear()
    preflight(config, {"download": True})
    assert "kagglehub" not in asked


def test_dvc_stages_need_dvc_initialized(config, installed, monkeypatch):
    with pytest.raises(RuntimeError, match="DVC"):
        preflight(config, {"dvc_data": True})
    (config.root / ".dvc").mkdir()
    monkeypatch.setattr(workflow.shutil, "which", lambda name: None)
    with pytest.raises(RuntimeError, match="DVC"):
        preflight(config, {"dvc_models": True})
    monkeypatch.setattr(workflow.shutil, "which", lambda name: "/usr/bin/dvc")
    assert preflight(config, {"dvc_models": True}) == {"dvc_models": "EJECUTAR / reutilizar si coincide"}


def test_training_without_data_or_manifest_is_rejected(config, installed):
    with pytest.raises(FileNotFoundError, match="datos locales"):
        preflight(config, {"prepare": True})
    config.raw.mkdir(parents=True)
    with pytest.raises(FileNotFoundError, match="manifiesto"):
        preflight(config, {"cnn": True})
    plan = preflight(config, {"prepare": True, "cnn": True, "hpo": False})
    assert plan["hpo"] == "omitir"


def test_load_manifest_requires_prepare(config):
    with pytest.raises(FileNotFoundError, match="prepare_data"):
        load_manifest(config)
