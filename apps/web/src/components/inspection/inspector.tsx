"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type InspectionModel,
  type LoadStage,
  type Prediction,
  loadInspectionModel,
  modelLoadFailure,
} from "@/lib/model/loader";
import { type PixelSource, centerSquareCrop, drawModelInput } from "@/lib/model/preprocess";
import { decodeInspectionFile, INSPECTION_IMAGE_TYPES, InspectionFileError, type BatchInput } from "@/lib/inspections/manual-batch";
import { DEFAULT_STATION_CONFIG } from "@/lib/station/config";
import { createDetector, DETECTION_INTERVAL_MS, DETECTION_SIZE, frameDifference, toGrayscale } from "@/lib/station/detector";
import { Icon } from "@/components/ui/icon";
import { requestImageUpload, saveInspection } from "@/app/panel/inspeccion/actions";
import {
  persistManualInspection,
  type PendingManualInspection,
  type SaveDeps,
  type Target,
} from "@/lib/inspections/manual-save";
import type { RecordInspectionInput } from "@/lib/inspections/schema";
import { SaveStatus, TargetPicker, useInspectionTarget, type SaveState } from "./record-panel";
import { BatchPanel } from "./batch-panel";

type ModelState =
  | { status: "idle" }
  | { status: "loading"; stage: LoadStage; progress?: number }
  | { status: "retrying"; stage: LoadStage; progress?: number }
  | { status: "ready"; model: InspectionModel }
  | { status: "error"; message: string; retryable: boolean };

type Mode = "upload" | "camera" | "batch";

type Result = Prediction & { label: string };

const stageText: Record<LoadStage, string> = {
  manifest: "Consultando la versión activa del modelo…",
  backend: "Preparando la aceleración del navegador…",
  cache: "Buscando el modelo guardado en este equipo…",
  download: "Descargando el modelo…",
  warmup: "Preparando la primera inspección…",
};

const backendText = {
  webgl: "WebGL (GPU)",
  wasm: "WebAssembly",
  cpu: "CPU (lento)",
} as const;

/** Subida a R2 con URL prefirmada y registro por Server Action (ADR 0005). */
const saveDeps: SaveDeps = {
  requestUpload: () => requestImageUpload(),
  put: async (url, headers, body) => (await fetch(url, { method: "PUT", headers, body })).status,
  save: (input) => saveInspection(input as RecordInspectionInput),
};

const toJpeg = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Sin foto"))), "image/jpeg", 0.85),
  );

const percent = (value: number) =>
  `${(value * 100).toLocaleString("es-PE", { maximumFractionDigits: 1 })} %`;

function manualCapture(model: InspectionModel, prediction: Prediction, photo: Blob, clientId: string,
  source: PendingManualInspection["source"], capturedAt: string): PendingManualInspection {
  const { backend, version, threshold } = model.info;
  return {
    clientId, photo, source, modelVersion: version, predictedVerdict: prediction.verdict,
    confidence: prediction.confidence, thresholdApplied: threshold, inferenceMs: prediction.inferenceMs,
    ...(backend === "webgl" ? { backend: "WEBGL" } : backend === "wasm" ? { backend: "WASM" } : {}),
    capturedAt,
  };
}

export function Inspector({ manifestUrl }: { manifestUrl: string }) {
  const [modelState, setModelState] = useState<ModelState>({
    status: "idle",
  });
  const [attempt, setAttempt] = useState(0);
  const initializing = useRef(false);
  const statusRef = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<Mode>("upload");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [batchActive, setBatchActive] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const modelRef = useRef<InspectionModel | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const target = useInspectionTarget();
  const pendingRef = useRef<PendingManualInspection | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const saving = saveState.status === "saving";

  /** Registra la captura pendiente; la conserva si falla para poder reintentar (HU35-T03). */
  const register = useCallback(async (to: Partial<Target>) => {
    const pending = pendingRef.current;
    if (!pending) return;
    if (!to.batchId) {
      setSaveState({ status: "waiting" });
      return;
    }
    setSaveState({ status: "saving" });
    const outcome = await persistManualInspection(
      pending,
      { batchId: to.batchId, ...(to.shiftId ? { shiftId: to.shiftId } : {}) },
      saveDeps,
    );
    if (pendingRef.current?.clientId !== pending.clientId) return;
    if (outcome.ok) {
      pendingRef.current = null;
      setSaveState({ status: "saved", id: outcome.id });
    } else {
      pendingRef.current = outcome.pending;
      setSaveState({ status: "error", message: outcome.message, retryable: outcome.retryable });
    }
  }, []);

  const reportInputError = useCallback((message: string | null) => {
    setInputError(message);
    if (message) setResult(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let owned: InspectionModel | null = null;
    initializing.current = true;
    loadInspectionModel(manifestUrl, (stage, progress) => {
      if (!cancelled)
        setModelState({
          status: attempt ? "retrying" : "loading",
          stage,
          progress,
        });
    })
      .then((model) => {
        if (cancelled) return model.dispose();
        owned = model;
        modelRef.current = model;
        initializing.current = false;
        setModelState({ status: "ready", model });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          initializing.current = false;
          const failure = modelLoadFailure(error);
          setModelState({
            status: "error",
            message: failure.message,
            retryable: failure.retryable,
          });
        }
      });
    return () => {
      cancelled = true;
      owned?.dispose();
      modelRef.current = null;
    };
  }, [manifestUrl, attempt]);

  function retry() {
    if (
      initializing.current ||
      modelState.status !== "error" ||
      !modelState.retryable
    )
      return;
    initializing.current = true;
    statusRef.current?.focus();
    setResult(null);
    setInputError(null);
    setModelState({ status: "retrying", stage: "manifest" });
    setAttempt((value) => value + 1);
  }

  const inspect = useCallback(async (source: PixelSource, label: string) => {
    const model = modelRef.current;
    const canvas = previewRef.current;
    if (!model || !canvas) return;
    setBusy(true);
    setInputError(null);
    setResult(null);
    pendingRef.current = null;
    setSaveState({ status: "idle" });
    let prediction: Prediction;
    const capturedAt = new Date().toISOString();
    try {
      drawModelInput(source, canvas, model.info.input);
      prediction = await model.predict(canvas);
      setResult({ ...prediction, label });
    } catch {
      setInputError(
        "No se pudo inspeccionar la imagen. Comprueba el encuadre y vuelve a intentarlo.",
      );
      setBusy(false);
      return;
    }
    try {
      pendingRef.current = manualCapture(model, prediction, await toJpeg(canvas), crypto.randomUUID(),
        mode === "camera" ? "CAMERA" : "UPLOAD", capturedAt);
    } catch {
      setSaveState({ status: "error", message: "No se pudo preparar la foto de la captura.", retryable: false });
      setBusy(false);
      return;
    }
    setBusy(false);
    void register({ batchId: target.batchId, shiftId: target.shiftId });
  }, [mode, register, target.batchId, target.shiftId]);

  const ready = modelState.status === "ready";

  async function prepareBatchCapture(input: BatchInput, id: string) {
    const model = modelRef.current;
    if (!model) throw new Error("Modelo no disponible");
    const capturedAt = input.kind === "camera" ? input.capturedAt : new Date().toISOString();
    const bitmap = input.kind === "file" ? await decodeInspectionFile(input.file) : await createImageBitmap(input.photo);
    try {
      const canvas = document.createElement("canvas");
      drawModelInput(bitmap, canvas, model.info.input);
      const prediction = await model.predict(canvas);
      return manualCapture(model, prediction, input.kind === "camera" ? input.photo : await toJpeg(canvas),
        id, input.kind === "camera" ? "CAMERA" : "UPLOAD", capturedAt);
    } finally {
      bitmap.close();
    }
  }

  async function captureBatchFrame(video: HTMLVideoElement) {
    const model = modelRef.current;
    if (!model) throw new Error("Modelo no disponible");
    const capturedAt = new Date().toISOString();
    const canvas = document.createElement("canvas");
    drawModelInput(video, canvas, model.info.input);
    return { kind: "camera" as const, photo: await toJpeg(canvas), capturedAt };
  }

  return (
    <div className="flex flex-col gap-6">
      <section
        ref={statusRef}
        tabIndex={-1}
        aria-label="Estado del modelo"
        className="rounded-xl"
      >
        <ModelStatus state={modelState} onRetry={retry} />
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(19rem,1fr)]">
        <section
          aria-labelledby="entrada"
          aria-busy={!ready}
          className="ui-card overflow-hidden p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-[0.15em] text-primary">Estación de inspección</p>
              <h2 id="entrada" className="text-xl font-semibold">Pieza a inspeccionar</h2>
            </div>
          </div>
          <div className="mt-5">
            <TargetPicker
              state={target.state}
              batchId={target.batchId}
              shiftId={target.shiftId}
              disabled={saving || batchActive}
              onBatch={(id) => {
                target.chooseBatch(id);
                if (saveState.status === "waiting") void register({ batchId: id, shiftId: target.shiftId });
              }}
              onShift={target.chooseShift}
              onRefresh={() => void target.refresh()}
            />
          </div>
          <div className="mt-5">
            {mode === "batch" ? (
              <BatchPanel
                target={ready && target.state.status === "ready" && target.batchId
                  ? { batchId: target.batchId, shiftId: target.shiftId || undefined } : null}
                prepare={prepareBatchCapture}
                capture={captureBatchFrame}
                saveDeps={saveDeps}
                onSessionChange={setBatchActive}
                Camera={CameraInput}
                onCameraError={reportInputError}
              />
            ) : mode === "upload" ? (
              <UploadInput
                disabled={!ready || busy || saving}
                onImage={inspect}
                onError={reportInputError}
              />
            ) : (
              <CameraInput
                disabled={!ready || busy || saving}
                onFrame={inspect}
                onError={reportInputError}
              />
            )}
          </div>
          {inputError ? (
            <p
              role="alert"
              className="mt-4 rounded-lg border border-defect/40 bg-defect/5 px-4 py-3 text-sm text-defect"
            >
              {inputError}
            </p>
          ) : null}
        </section>

        <section aria-labelledby="resultado" className="ui-card p-5 sm:p-6">
          <p className="mb-1 text-xs font-semibold uppercase tracking-[0.15em] text-primary">Análisis local</p>
          <h2 id="resultado" className="text-xl font-semibold">{mode === "batch" ? "Modo de inspección" : "Resultado"}</h2>
          <div hidden={mode === "batch"} className={mode === "batch" ? "hidden" : "mt-5 flex flex-col gap-6"}>
            <div aria-live="polite" aria-busy={busy}>
              {busy ? (
                <p
                  role="status"
                  className="rounded-xl border border-primary/40 bg-primary/5 p-4 text-primary"
                >
                  Inspeccionando…
                </p>
              ) : result ? (
                <Verdict result={result} />
              ) : (
                <p className="leading-7 text-muted-foreground">
                  Sube una foto de la pieza o usa la cámara. El análisis se hace
                  en este navegador; al registrar la inspección, la foto se guarda
                  en el almacenamiento privado de tu empresa.
                </p>
              )}
            </div>
            <SaveStatus
              state={saveState}
              onRetry={() => void register({ batchId: target.batchId, shiftId: target.shiftId })}
            />
            <figure className="flex flex-col gap-2 border-t border-border pt-5">
              <canvas
                ref={previewRef}
                width={400}
                height={400}
                aria-label="Imagen que analizó el modelo"
                className="aspect-square w-40 max-w-full rounded-lg border border-border bg-background"
              />
              <figcaption className="text-xs text-muted-foreground">
                Lo que ve el modelo: recorte cuadrado a 400×400.
              </figcaption>
            </figure>
          </div>
          <div className="mt-6 border-t border-border pt-5">
            <p className="mb-3 text-sm font-medium">Origen de la imagen</p>
            <div role="group" aria-label="Origen de la imagen" className="grid gap-2 sm:grid-cols-3 xl:grid-cols-1">
              {(["camera", "upload", "batch"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  disabled={busy || saving || (batchActive && value !== mode)}
                  aria-pressed={mode === value}
                  onClick={() => {
                    setInputError(null);
                    setMode(value);
                  }}
                  className="flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium text-muted-foreground aria-pressed:border-primary aria-pressed:bg-primary/15 aria-pressed:text-primary"
                >
                  <Icon name={value === "upload" ? "upload" : "camera"} className="h-4 w-4" />
                  {value === "batch" ? "Inspeccionar lote" : value === "upload" ? "Subir imagen" : "Cámara"}
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
      <section className="ui-card px-5 py-5 sm:px-6" aria-labelledby="flujo-inspeccion">
        <h2 id="flujo-inspeccion" className="font-semibold">Flujo de inspección</h2>
        <ol className="mt-4 grid gap-4 sm:grid-cols-3">
          {[
            ["1", "Elige lote y origen", "Selecciona el lote y usa la cámara o sube una imagen."],
            ["2", "Analiza la pieza", "Encuadra la pieza y ejecuta la inspección."],
            ["3", "Queda registrada", "Revisa el veredicto; la foto y el resultado se guardan en el historial."],
          ].map(([number, title, description]) => (
            <li key={number} className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-bold text-primary">{number}</span>
              <div><p className="text-sm font-semibold">{title}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p></div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function ModelStatus({
  state,
  onRetry,
}: {
  state: ModelState;
  onRetry: () => void;
}) {
  if (state.status === "idle")
    return (
      <p role="status" className="ui-card p-4 text-sm text-muted-foreground">
        El modelo aún no se ha inicializado. Preparando la inspección…
      </p>
    );
  if (state.status === "error") {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="rounded-lg border border-defect/40 bg-defect/5 px-4 py-3 text-sm text-defect"
      >
        <p className="font-semibold">No se pudo cargar el modelo</p>
        <p className="mt-2 leading-6">{state.message}</p>
        {state.retryable ? (
          <button type="button" onClick={onRetry} className="ui-button mt-4">
            Reintentar inicialización
          </button>
        ) : null}
      </div>
    );
  }
  if (state.status === "loading" || state.status === "retrying") {
    const progress =
      state.stage === "download" && state.progress !== undefined
        ? ` ${Math.round(state.progress * 100)} %`
        : "";
    return (
      <p
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-4 text-sm text-muted-foreground"
      >
        <Icon
          name="scan"
          className="h-5 w-5 shrink-0 text-primary motion-safe:animate-pulse"
        />
        <span>
          {state.status === "retrying" ? (
            <strong className="mb-1 block font-semibold text-foreground">
              Reintentando la inicialización…
            </strong>
          ) : null}
          {stageText[state.stage]}
          {progress}
        </span>
      </p>
    );
  }
  const { info } = state.model;
  const provisional = info.version.startsWith("0.");
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-4 text-sm"
    >
      <Icon name="check" className="h-5 w-5 shrink-0 text-ok" />
      <span className="font-medium">
        Modelo {info.version}
        {provisional ? (
          <span className="ml-2 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning">
            Provisional
          </span>
        ) : null}
      </span>
      <span className="text-muted-foreground">{backendText[info.backend]}</span>
      <span className="text-muted-foreground">
        Umbral{" "}
        {info.threshold.toLocaleString("es-PE", { maximumFractionDigits: 4 })}
      </span>
      <span className="text-muted-foreground">
        {info.source === "cache" ? "Desde este equipo" : "Descargado"} en{" "}
        {(info.loadMs / 1000).toLocaleString("es-PE", {
          maximumFractionDigits: 1,
        })}{" "}
        s
      </span>
      {info.offline ? (
        <span className="font-medium text-warning">
          Sin conexión: usando la última versión guardada
        </span>
      ) : null}
    </div>
  );
}

function Verdict({ result }: { result: Result }) {
  const defective = result.verdict === "DEFECTIVE";
  return (
    <div className="flex flex-col gap-4">
      <p
        data-testid="veredicto"
        data-verdict={result.verdict}
        className={`flex items-center gap-3 rounded-xl border px-4 py-4 text-2xl font-bold tracking-tight ${
          defective
            ? "border-defect/50 bg-defect/10 text-defect"
            : "border-ok/50 bg-ok/10 text-ok"
        }`}
      >
        <Icon
          name={defective ? "alert" : "check"}
          className="h-7 w-7 shrink-0"
        />
        {defective ? "Defectuosa" : "OK"}
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div>
          <dt className="text-muted-foreground">Confianza</dt>
          <dd className="text-base font-semibold tabular-nums">
            {percent(result.confidence)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Probabilidad de defecto</dt>
          <dd
            data-testid="probabilidad"
            className="text-base font-semibold tabular-nums"
          >
            {percent(result.defectProbability)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Tiempo de análisis</dt>
          <dd className="font-medium tabular-nums">
            <data data-testid="inference-ms" value={result.inferenceMs}>{Math.round(result.inferenceMs)} ms</data>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Imagen</dt>
          <dd className="truncate font-medium" title={result.label}>
            {result.label}
          </dd>
        </div>
      </dl>
    </div>
  );
}

type InputProps = {
  disabled: boolean;
  onError: (message: string | null) => void;
};

function UploadInput({
  disabled,
  onImage,
  onError,
}: InputProps & { onImage: (source: PixelSource, label: string) => Promise<void> }) {
  const [dragging, setDragging] = useState(false);
  const decoding = useRef(false);

  async function handle(file: File | undefined) {
    if (!file || disabled || decoding.current) return;
    decoding.current = true;
    try {
      const bitmap = await decodeInspectionFile(file);
      try {
        await onImage(bitmap, file.name);
      } finally {
        bitmap.close();
      }
    } catch (error) {
      onError(error instanceof InspectionFileError
        ? error.message : "No se pudo leer la imagen. Prueba con otro archivo.");
    } finally {
      decoding.current = false;
    }
  }

  return (
    <label
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!disabled) void handle(event.dataTransfer.files[0]);
      }}
      className={`flex min-h-72 cursor-pointer flex-col items-center justify-center gap-4 rounded-xl border border-dashed bg-background px-5 py-10 text-center transition-colors focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-ring ${
        dragging
          ? "border-primary bg-primary/5"
          : "border-input-border hover:border-primary"
      } ${disabled ? "pointer-events-none opacity-60" : ""}`}
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary">
        <Icon name="upload" className="h-6 w-6" />
      </span>
      <span className="max-w-xs text-base font-semibold">
        Arrastra una foto de la pieza o haz clic para elegirla
      </span>
      <span className="text-sm text-muted-foreground">
        JPG o PNG de hasta 5 MB. Si no es cuadrada, se usa el centro.
      </span>
      <input
        type="file"
        accept={INSPECTION_IMAGE_TYPES}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          void handle(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </label>
  );
}

function CameraInput({
  disabled,
  onFrame,
  onError,
  batch,
}: InputProps & {
  onFrame?: (source: PixelSource, label: string) => void;
  batch?: { continuous: boolean; onCapture(video: HTMLVideoElement): Promise<void> };
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [active, setActive] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [cameraStatus, setCameraStatus] = useState(
    "Esperando permiso y el primer fotograma de la cámara…",
  );
  // Selector de cámara (HU34-T01, RIKDP-187): "" = la trasera o la que elija el navegador.
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [deviceId, setDeviceId] = useState(rememberedCamera);
  const selectorId = useId();
  const continuous = batch?.continuous ?? false;
  const onCapture = batch?.onCapture;
  const captureHandler = useRef(onCapture);
  const captureBlocked = useRef(disabled);
  useEffect(() => {
    captureHandler.current = onCapture;
    captureBlocked.current = disabled;
  }, [onCapture, disabled]);

  useEffect(() => {
    const video = videoRef.current;
    if (!continuous || !live || !video) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = DETECTION_SIZE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      onError("No se pudo iniciar el detector de piezas.");
      return;
    }
    const detector = createDetector(DEFAULT_STATION_CONFIG);
    let background: Uint8Array | undefined;
    let previous: Uint8Array | undefined;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight || captureBlocked.current || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      const { sx, sy, size } = centerSquareCrop(video.videoWidth, video.videoHeight);
      context.drawImage(video, sx, sy, size, size, 0, 0, DETECTION_SIZE, DETECTION_SIZE);
      const frame = toGrayscale(context.getImageData(0, 0, DETECTION_SIZE, DETECTION_SIZE).data);
      background ??= frame;
      const event = detector.step({
        presence: frameDifference(frame, background),
        motion: previous ? frameDifference(frame, previous) : 0,
        at: performance.now(),
      });
      previous = frame;
      if (event && captureHandler.current) {
        inFlight = true;
        void captureHandler.current(video).finally(() => { inFlight = false; });
      }
    }, DETECTION_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [continuous, live, onError]);

  useEffect(() => {
    if (!active) return;
    const video = videoRef.current;
    let stream: MediaStream | null = null;
    let cancelled = false;
    let failed = false;
    let frameTimer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(frameTimer);
      stream?.getTracks().forEach((track) => {
        track.removeEventListener("ended", disconnected);
        track.stop();
      });
      if (video) video.srcObject = null;
    };
    const fail = (message: string) => {
      if (cancelled || failed) return;
      failed = true;
      release();
      setLive(false);
      setCameraStatus("Cámara no disponible. Puedes volver a intentarlo.");
      onError(message);
    };
    const disconnected = () => fail(
      "La cámara se desconectó o se revocó el permiso. Comprueba la conexión y vuelve a intentarlo.",
    );
    const firstFrame = () => {
      if (
        cancelled || failed || !video || video.readyState < 2 ||
        !video.videoWidth || !video.videoHeight
      ) return;
      clearTimeout(frameTimer);
      setLive(true);
      setCameraStatus("Cámara lista para capturar.");
    };
    video?.addEventListener("loadeddata", firstFrame);
    video?.addEventListener("playing", firstFrame);
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          fail("Este navegador no permite usar la cámara. Abre la aplicación mediante HTTPS en un navegador compatible.");
          return;
        }
        let media: MediaStream;
        try {
          media = await navigator.mediaDevices.getUserMedia(cameraConstraints(deviceId));
        } catch (error: unknown) {
          // La cámara recordada ya no está conectada: se vuelve a la predeterminada.
          const missing = error instanceof DOMException && ["NotFoundError", "OverconstrainedError"].includes(error.name);
          if (!deviceId || !missing) throw error;
          rememberCamera("");
          media = await navigator.mediaDevices.getUserMedia(cameraConstraints(""));
        }
        if (cancelled)
          return media.getTracks().forEach((track) => track.stop());
        stream = media;
        // Los nombres de las cámaras solo se conocen después de conceder el permiso.
        const list = await listCameras();
        if (cancelled) return;
        setDevices(list);
        if (!video || !media.getVideoTracks().length || media.getVideoTracks().some((track) => track.readyState === "ended")) {
          disconnected();
          return;
        }
        media.getVideoTracks().forEach((track) => track.addEventListener("ended", disconnected));
        video.srcObject = media;
        frameTimer = setTimeout(() => fail(
          "La cámara no envía imágenes. Comprueba que no esté ocupada y vuelve a intentarlo.",
        ), 15_000);
        await video.play();
        firstFrame();
      } catch (error: unknown) {
        const denied =
          error instanceof DOMException && error.name === "NotAllowedError";
        fail(
          denied
            ? "El navegador no tiene permiso para usar la cámara. Actívalo en la barra de direcciones y vuelve a intentarlo."
            : "No se pudo iniciar una cámara disponible. Comprueba la conexión y que no esté ocupada por otra aplicación.",
        );
      }
    }
    // Conectar o desconectar una cámara USB actualiza la lista sin reiniciar la actual.
    const refreshDevices = () => {
      void listCameras().then((list) => {
        if (!cancelled) setDevices(list);
      });
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    void start();
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
      video?.removeEventListener("loadeddata", firstFrame);
      video?.removeEventListener("playing", firstFrame);
      release();
    };
  }, [onError, active, attempt, deviceId]);

  return (
    <div className="flex flex-col gap-4">
      <div className="relative overflow-hidden rounded-xl bg-acero-950">
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="Vista de la cámara"
          className="aspect-video w-full object-cover"
        />
        {/* Guía de encuadre: el modelo solo ve este cuadrado central. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <div className="aspect-square h-full rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(11,27,41,0.45)]" />
        </div>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {cameraStatus}
      </p>
      {devices.length > 0 ? (
        <div className="flex flex-col gap-1.5 text-sm font-medium">
          <label htmlFor={selectorId}>Cámara</label>
          <select
            id={selectorId}
            className="ui-input"
            value={deviceId}
            disabled={disabled || devices.length < 2}
            onChange={(event) => {
              const id = event.target.value;
              rememberCamera(id);
              setLive(false);
              onError(null);
              setCameraStatus("Cambiando de cámara…");
              setActive(true);
              setDeviceId(id);
            }}
          >
            <option value="">Predeterminada (trasera si hay)</option>
            {devices.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || `Cámara ${index + 1}`}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {!batch && <button
        type="button"
        disabled={disabled || !live}
        onClick={() => {
          const video = videoRef.current;
          const stream = video?.srcObject as MediaStream | null;
          if (
            !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight ||
            !stream?.getVideoTracks().some((track) => track.readyState === "live" && !track.muted)
          ) {
            onError("La cámara no tiene un fotograma disponible. Comprueba la conexión y vuelve a intentarlo.");
            return;
          }
          onFrame?.(
            video,
            `Cámara · ${new Date().toLocaleTimeString("es-PE")}`,
          );
        }}
        className="ui-button"
      >
        Inspeccionar
      </button>}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="ui-button"
          onClick={() => {
            setLive(false);
            onError(null);
            setCameraStatus("Esperando permiso y el primer fotograma de la cámara…");
            setActive(true);
            setAttempt((value) => value + 1);
          }}
        >
          Reintentar cámara
        </button>
        <button
          type="button"
          className="ui-button"
          disabled={!active}
          onClick={() => {
            setLive(false);
            setActive(false);
            onError(null);
            setCameraStatus("Cámara detenida.");
          }}
        >
          Detener cámara
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        Centra la pieza dentro del cuadro, con buena luz y sin movimiento.
      </p>
    </div>
  );
}

type CameraDevice = { deviceId: string; label: string };

const CAMERA_KEY = "rikuydeep-camara";

function rememberedCamera(): string {
  try {
    return window.localStorage.getItem(CAMERA_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberCamera(deviceId: string) {
  try {
    if (deviceId) window.localStorage.setItem(CAMERA_KEY, deviceId);
    else window.localStorage.removeItem(CAMERA_KEY);
  } catch {
    // Sin almacenamiento local: solo se pierde la preferencia.
  }
}

/** Restricciones de getUserMedia: la cámara elegida o, si no hay, la trasera. */
export function cameraConstraints(deviceId: string): MediaStreamConstraints {
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  return {
    video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: "environment", ...size },
    audio: false,
  };
}

async function listCameras(): Promise<CameraDevice[]> {
  try {
    const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
    return all
      .filter((device) => device.kind === "videoinput" && device.deviceId)
      .map((device) => ({ deviceId: device.deviceId, label: device.label }));
  } catch {
    return [];
  }
}
