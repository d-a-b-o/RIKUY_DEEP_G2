"""RIKDP-261: contratos de las entradas de línea de comandos y validaciones sin TensorFlow.

Las funciones que cargan Keras o abren Chromium se prueban en los gates reales
(model-regression.yml y pt1-parity.yml). Aquí se cubre lo que decide el código
de salida y el reporte: 0 = aprobado, 1 = rechazado, 2 = evaluación incompleta.
"""

import json
import sys
import types

import numpy as np
import pytest
from ml import (
    capture_evaluation,
    independent_metrics,
    preprocessing,
    preprocessing_parity,
    pt1_validation,
    quality_gate,
    regression,
    regression_data,
    regression_negative,
    reproducibility,
)
from PIL import Image


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def run_main(module, monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", [module.__name__, *args])
    return module.main()


# --- independent_metrics (RIKDP-131) ---------------------------------------------------------


@pytest.mark.parametrize(("passed", "code"), [(True, 0), (False, 1)])
def test_independent_metrics_exit_code_follows_the_policy(tmp_path, monkeypatch, passed, code):
    report = {"passed": passed, "metrics": {"recall": 1.0}}
    monkeypatch.setattr(independent_metrics, "measure", lambda root, run: report)
    output = tmp_path / "out.json"
    assert run_main(independent_metrics, monkeypatch, "--run", "x", "--output", str(output)) == code
    assert read(output) == report


def test_independent_metrics_failure_is_reported_as_incomplete(tmp_path, monkeypatch):
    def boom(root, run):
        raise ValueError("La corrida y el dataset no coinciden.")

    monkeypatch.setattr(independent_metrics, "measure", boom)
    output = tmp_path / "out.json"
    assert run_main(independent_metrics, monkeypatch, "--run", "x", "--output", str(output)) == 2
    assert read(output) == {"passed": False, "status": "incomplete", "error": "La corrida y el dataset no coinciden."}


@pytest.mark.parametrize("threshold", [0, 1, float("nan")])
def test_independent_metrics_rejects_an_invalid_threshold(threshold):
    rows = [{"path": str(i), "label": int(i >= 78), "split": "test"} for i in range(195)]
    with pytest.raises(ValueError, match="Umbral"):
        independent_metrics.evaluate_predictions(rows, np.full(195, 0.5), threshold)


# --- regression_negative (RIKDP-145) ---------------------------------------------------------


def rejected_report(**changes):
    report = {"passed": False, "scope": "real_keras_baseline_vs_candidate", "rows": [{}] * 50, "discrepancies": 10}
    report.update(changes)
    return report


def test_negative_control_only_counts_a_real_rejection():
    assert regression_negative.verify_rejection(1, rejected_report())
    assert not regression_negative.verify_rejection(0, rejected_report())
    assert not regression_negative.verify_rejection(1, rejected_report(passed=True))
    assert not regression_negative.verify_rejection(1, rejected_report(scope="mock"))
    assert not regression_negative.verify_rejection(1, rejected_report(rows=[{}] * 49))
    assert not regression_negative.verify_rejection(1, rejected_report(discrepancies=2))


def test_negative_control_prepare_only_stops_before_the_gate(tmp_path, monkeypatch):
    monkeypatch.setattr(regression_negative, "prepare", lambda config, output: output / "config.json")
    monkeypatch.setattr(regression_negative.subprocess, "run", lambda *a, **k: pytest.fail("no debe correr el gate"))
    assert run_main(regression_negative, monkeypatch, "--output", str(tmp_path), "--prepare-only") == 0


@pytest.mark.parametrize(("gate_exit", "expected"), [(1, 0), (0, 1)])
def test_negative_control_proof_requires_the_gate_to_reject(tmp_path, monkeypatch, gate_exit, expected):
    (tmp_path / "regression").mkdir()
    (tmp_path / "regression/regression.json").write_text(json.dumps(rejected_report()), encoding="utf-8")
    (tmp_path / "provenance.json").write_text(json.dumps({"scope": "deliberately_degraded_copy"}), encoding="utf-8")
    monkeypatch.setattr(regression_negative, "prepare", lambda config, output: output / "config.json")
    monkeypatch.setattr(
        regression_negative.subprocess, "run", lambda *a, **k: types.SimpleNamespace(returncode=gate_exit)
    )
    assert run_main(regression_negative, monkeypatch, "--output", str(tmp_path)) == expected
    proof = read(tmp_path / "RIKDP-145.json")
    assert proof["gate_exit_code"] == gate_exit and proof["passed"] is (expected == 0)


def test_negative_control_failure_is_reported_as_incomplete(tmp_path, monkeypatch):
    def boom(config, output):
        raise ValueError("Se requiere el conjunto real.")

    monkeypatch.setattr(regression_negative, "prepare", boom)
    assert run_main(regression_negative, monkeypatch, "--output", str(tmp_path)) == 2
    assert read(tmp_path / "RIKDP-145.json")["status"] == "incomplete"


# --- capture_evaluation (RIKDP-254) ----------------------------------------------------------


def test_capture_metric_changes_are_in_percentage_points():
    changes = capture_evaluation.compare_metrics({"accuracy": 0.99, "recall": 1.0}, {"accuracy": 0.95, "recall": 0.9})
    assert changes["accuracy_drop_percentage_points"] == pytest.approx(4)
    assert changes["recall_drop_percentage_points"] == pytest.approx(10)


@pytest.mark.parametrize(
    "args",
    [
        ["--prepare", "capturas"],  # falta --device
        ["--prepare", "capturas", "--device", "webcam", "--run", "r"],  # mezcla preparar y evaluar
        ["--manifest", "m.json"],  # evaluar sin --run
    ],
)
def test_capture_cli_rejects_inconsistent_arguments(tmp_path, monkeypatch, args):
    output = tmp_path / "out.json"
    assert run_main(capture_evaluation, monkeypatch, *args, "--output", str(output)) == 2
    assert read(output)["status"] == "incomplete"


def test_capture_cli_prepare_and_measure(tmp_path, monkeypatch):
    monkeypatch.setattr(capture_evaluation, "prepare", lambda directory, device: tmp_path / "manifest.json")
    assert run_main(capture_evaluation, monkeypatch, "--prepare", str(tmp_path), "--device", "webcam") == 0
    monkeypatch.setattr(capture_evaluation, "measure", lambda manifest, run, baseline: {"passed": True})
    output = tmp_path / "out.json"
    assert run_main(capture_evaluation, monkeypatch, "--manifest", "m", "--run", "r", "--output", str(output)) == 0
    assert read(output) == {"passed": True}


def test_capture_tensor_crops_to_a_centered_square(tmp_path):
    pixels = np.zeros((40, 100, 3), dtype=np.uint8)
    pixels[:, 30:70] = 255  # solo la franja central sobrevive al recorte cuadrado
    path = tmp_path / "landscape.png"
    Image.fromarray(pixels).save(path)
    tensor = capture_evaluation.capture_tensor(path)
    assert tensor.shape == (1, 400, 400, 3) and tensor.dtype == np.float32
    assert tensor.min() == pytest.approx(1.0)


# --- reproducibility (RIKDP-101) -------------------------------------------------------------


@pytest.mark.parametrize(
    "args", [[], ["--left", "a"], ["--train-twice"], ["--train-twice", "--reference", "r", "--left", "a"]]
)
def test_reproducibility_cli_rejects_inconsistent_arguments(tmp_path, monkeypatch, args):
    output = tmp_path / "out.json"
    assert run_main(reproducibility, monkeypatch, *args, "--output", str(output)) == 2
    assert read(output)["status"] == "incomplete"


@pytest.mark.parametrize(("passed", "code"), [(True, 0), (False, 1)])
def test_reproducibility_cli_compares_the_given_runs(tmp_path, monkeypatch, passed, code):
    seen = []
    monkeypatch.setattr(
        reproducibility, "compare_runs", lambda left, right: seen.append((left, right)) or {"passed": passed}
    )
    output = tmp_path / "out.json"
    assert run_main(reproducibility, monkeypatch, "--left", "a", "--right", "b", "--output", str(output)) == code
    assert seen == [("a", "b")]


def test_reproducibility_trains_twice_with_distinct_tags(tmp_path, monkeypatch):
    params = {
        "seed": 7,
        "kind": "resnet50v2",
        "augmentation": True,
        "learning_rate": 1e-4,
        "dropout": 0.3,
        "fraction": 0.15,
    }
    reference = tmp_path / "ref"
    reference.mkdir()
    (reference / "started.json").write_text(json.dumps({"params": params}), encoding="utf-8")
    configs = []

    class FakeConfig:
        def __init__(self, root, experiment_tag, seed):
            self.root, self.experiment_tag, self.seed = root, experiment_tag, seed

    def fake_train(config, **kwargs):
        configs.append((config.experiment_tag, config.seed, kwargs["kind"]))
        return tmp_path / config.experiment_tag

    monkeypatch.setattr(
        reproducibility,
        "fields",
        lambda cls: [types.SimpleNamespace(name=n) for n in ("root", "experiment_tag", "seed")],
    )
    monkeypatch.setattr(reproducibility, "Config", FakeConfig)
    monkeypatch.setattr(reproducibility, "train", fake_train)
    runs = reproducibility.train_twice(tmp_path, reference)
    assert runs == [tmp_path / "pt1-repro-1", tmp_path / "pt1-repro-2"]
    assert configs == [("pt1-repro-1", 7, "resnet50v2"), ("pt1-repro-2", 7, "resnet50v2")]

    # Un fit que ya existía no cuenta como nueva ejecución.
    (tmp_path / "models/experiments/pt1-repro-1").mkdir(parents=True)
    monkeypatch.setattr(
        reproducibility, "train", lambda config, **kwargs: tmp_path / "models/experiments" / config.experiment_tag
    )
    with pytest.raises(ValueError, match="ya existe"):
        reproducibility.train_twice(tmp_path, reference)


# --- preprocessing_parity (RIKDP-85) ---------------------------------------------------------


@pytest.mark.parametrize(
    ("report", "code"), [({"status": "completed", "passed": True}, 0), ({"status": "completed", "passed": False}, 1)]
)
def test_parity_run_exit_code_follows_the_comparison(tmp_path, monkeypatch, report, code):
    monkeypatch.setattr(preprocessing_parity, "measure", lambda root, backend: report)
    assert preprocessing_parity.run(tmp_path, tmp_path / "out", "wasm") == code
    assert read(tmp_path / "out/RIKDP-85.json") == report


def test_parity_run_reports_missing_browser_as_incomplete(tmp_path, monkeypatch):
    def boom(root, backend):
        raise FileNotFoundError("node")

    monkeypatch.setattr(preprocessing_parity, "measure", boom)
    assert preprocessing_parity.run(tmp_path, tmp_path / "out") == 2
    report = read(tmp_path / "out/RIKDP-85.json")
    assert report["status"] == "incomplete" and report["error_type"] == "FileNotFoundError"


def test_parity_main_passes_the_backend(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(preprocessing_parity, "run", lambda root, output, backend: calls.append((output, backend)) or 0)
    assert run_main(preprocessing_parity, monkeypatch, "--output", str(tmp_path), "--backend", "webgl") == 0
    assert calls == [(tmp_path, "webgl")]


# --- preprocessing (RIKDP-258, lado Python) --------------------------------------------------


def test_augmentation_is_reproducible_with_a_seed_and_keeps_the_size(tmp_path):
    pixels = np.random.default_rng(1).integers(0, 256, (64, 48, 3), dtype=np.uint8)
    path = tmp_path / "piece.png"
    Image.fromarray(pixels).save(path)
    first = np.asarray(preprocessing.augment_training_image(path, seed=3))
    again = np.asarray(preprocessing.augment_training_image(Image.fromarray(pixels), seed=3))
    assert first.shape == (64, 48, 3)
    np.testing.assert_array_equal(first, again)
    assert not np.array_equal(first, np.asarray(preprocessing.augment_training_image(path, seed=4)))


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"paths": ["a.png"], "labels": [0], "training": False, "augment": True}, "sólo está permitida en train"),
        ({"paths": [], "labels": []}, "no vacíos"),
        ({"paths": ["a.png", "b.png"], "labels": [0]}, "no vacíos"),
        ({"paths": ["a.png"], "labels": [0], "batch_size": 0}, "batch_size"),
    ],
)
def test_tf_dataset_guards_run_before_touching_tensorflow(monkeypatch, kwargs, message):
    # Un módulo vacío basta: las validaciones fallan antes de usar tf.data.
    monkeypatch.setitem(sys.modules, "tensorflow", types.ModuleType("tensorflow"))
    with pytest.raises(ValueError, match=message):
        preprocessing.make_tf_dataset(**kwargs)


def test_reproducibility_rejects_comparing_a_run_with_itself(tmp_path):
    with pytest.raises(ValueError, match="independientes"):
        reproducibility.compare_runs(tmp_path, tmp_path)


# --- pt1_validation --------------------------------------------------------------------------


@pytest.mark.parametrize(("outcome", "code"), [({"passed": True}, 0), ({"passed": False}, 1), (None, 2)])
def test_pt1_validation_exit_codes(tmp_path, monkeypatch, outcome, code):
    def audit(source_report, run, export):
        if outcome is None:
            raise ValueError("Identidades de corrida diferentes.")
        return outcome

    monkeypatch.setattr(pt1_validation, "audit", audit)
    output = tmp_path / "out.json"
    args = ["--source-report", "s", "--run", "r", "--export", "e", "--output", str(output)]
    assert run_main(pt1_validation, monkeypatch, *args) == code
    assert read(output)["passed"] is (code == 0)


# --- regression.validate_golden (RIKDP-145) --------------------------------------------------


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"kind": "mock"}, "kind"),
        ({"rows": []}, "Cantidad"),
        ({"schema_version": 2}, "versión"),
    ],
)
def test_golden_manifest_contract_is_checked_first(tmp_path, changes, message):
    manifest = {"schema_version": 1, "classes": regression.CLASSES, "kind": "real", "rows": [{}] * 50}
    manifest.update(changes)
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        regression.validate_golden(tmp_path)


# --- regression_data (recuperación DVC del gate) --------------------------------------------


def test_dvc_retrieval_runs_hydrate_then_pull(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(regression_data, "hydrate", lambda catalog, remote, downloader: calls.append("hydrate"))
    monkeypatch.setattr(regression_data.subprocess, "run", lambda args, check: calls.append(args[3]))
    assert run_main(regression_data, monkeypatch, "--catalog", "c.json", "--remote", str(tmp_path)) == 0
    assert calls == ["hydrate", "remote", "pull"]


def test_dvc_retrieval_failure_blocks_the_gate(tmp_path, monkeypatch):
    def boom(catalog, remote, downloader):
        raise ValueError("ID público de Drive inválido.")

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(regression_data, "hydrate", boom)
    assert run_main(regression_data, monkeypatch) == 2
    assert read(tmp_path / "reports/regression/regression.json")["status"] == "retrieval_error"


# --- quality_gate.require_quality_gate --------------------------------------------------------


@pytest.mark.parametrize(
    ("report", "message"),
    [
        ({"passed": False, "failures": ["x"]}, "fallido"),
        ({"passed": True, "failures": [], "model_sha256": "otro", "golden_sha256": "g"}, "cambió"),
        ({"passed": True, "failures": [], "model_sha256": "m", "golden_sha256": "g", "golden_rows": []}, "imágenes"),
        (
            {
                "passed": True,
                "failures": [],
                "model_sha256": "m",
                "golden_sha256": "g",
                "golden_rows": [1],
                "sample_count": 50,
            },
            "incompleta",
        ),
    ],
)
def test_publication_is_blocked_by_stale_or_failed_evidence(report, message):
    with pytest.raises(RuntimeError, match=message):
        quality_gate.require_quality_gate(report, "m", "g", [1])


def test_quality_gate_flags_an_invalid_threshold():
    report = quality_gate.evaluate_quality_gate([], [], 1, expected_count=0)
    assert "Umbral inválido." in report["failures"]
