"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { loadBatchTotals } from "@/app/panel/inspeccion/actions";
import {
  batchDecision, INSPECTION_IMAGE_TYPES, inspectionFileError, processBatchItem, summarizeBatch,
  type BatchInput, type BatchItem,
} from "@/lib/inspections/manual-batch";
import type { PendingManualInspection, SaveDeps, Target } from "@/lib/inspections/manual-save";

const MAX_PIECES = 100;
const percent = (number: number) => number.toLocaleString("es-PE", { style: "percent", maximumFractionDigits: 1 });

export function BatchPanel({ target, prepare, capture, saveDeps, Camera, onCameraError, onSessionChange }: {
  target: Target | null;
  prepare: (input: BatchInput, id: string) => Promise<PendingManualInspection>;
  capture: (video: HTMLVideoElement) => Promise<Extract<BatchInput, { kind: "camera" }>>;
  saveDeps: SaveDeps;
  onSessionChange: (active: boolean) => void;
  Camera: ComponentType<{
    disabled: boolean;
    onError: (message: string | null) => void;
    batch: { continuous: boolean; onCapture(video: HTMLVideoElement): Promise<void> };
  }>;
  onCameraError: (message: string | null) => void;
}) {
  const [items, setItems] = useState<BatchItem[]>([]);
  const [processing, setProcessing] = useState(false);
  const [continuous, setContinuous] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [error, setError] = useState("");
  const rows = useRef<BatchItem[]>([]);
  const running = useRef(false);
  const destination = useRef<Target | null>(null);
  const [totals, setTotals] = useState<{ ok: number; defective: number; threshold: number } | null>(null);

  function update(next: BatchItem[]) {
    rows.current = next;
    setItems(next);
  }

  const summary = summarizeBatch(items, totals?.threshold ?? 0);
  const decision = totals ? batchDecision(totals.ok, totals.defective, totals.threshold) : null;
  const unfinished = summary.queued > 0 || summary.failed > 0 || processing || continuous;
  useEffect(() => {
    if (!unfinished) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unfinished]);

  async function refreshTotals(batchId: string) {
    try {
      const result = await loadBatchTotals(batchId);
      if (result.ok) {
        setTotals(result.data);
        return;
      }
    } catch {
      // El registro de las piezas ya se realizó; solo falla el resumen persistido.
    }
    setTotals(null);
    setError("No se pudo actualizar el resumen del lote. Las piezas registradas se conservan.");
  }

  async function begin(getItems: () => Promise<BatchItem[]>, retry = false) {
    if (!target || running.current) return;
    if (destination.current && (destination.current.batchId !== target.batchId || destination.current.shiftId !== target.shiftId)) {
      setError("Restablece el lote y turno de esta sesión para continuar.");
      return;
    }
    running.current = true;
    onSessionChange(true);
    setProcessing(true);
    setError("");
    try {
      const next = await getItems();
      if (!destination.current) {
        destination.current = target;
      }
      update(next);
      for (const item of next) {
        if (item.status !== "queued" && !(retry && item.status === "retry")) continue;
        const result = await processBatchItem(item, destination.current, prepare, saveDeps);
        update(rows.current.map((row) => row.id === result.id ? result : row));
      }
      await refreshTotals(destination.current.batchId);
    } catch {
      setError("No se pudo añadir la captura. Cambia la pieza y vuelve a intentarlo.");
      setContinuous(false);
    } finally {
      running.current = false;
      setProcessing(false);
      if (!rows.current.length) onSessionChange(false);
    }
  }

  async function addFiles(files: FileList) {
    const entries = Array.from(files);
    if (!entries.length) return;
    const available = MAX_PIECES - rows.current.length;
    if (entries.length > available) {
      setError(`Puedes añadir hasta ${available} imágenes a este lote de inspección.`);
      return;
    }
    await begin(async () => [...rows.current, ...entries.map((file): BatchItem => {
      const id = crypto.randomUUID();
      const message = inspectionFileError(file);
      return message
        ? { id, label: file.name, status: "failed", message }
        : { id, label: file.name, status: "queued", input: { kind: "file", file } };
    })]);
  }

  async function addCapture(video: HTMLVideoElement) {
    if (rows.current.length >= MAX_PIECES) {
      setContinuous(false);
      setError("Se alcanzó el máximo de 100 piezas de esta sesión.");
      return;
    }
    await begin(async () => [...rows.current, {
      id: crypto.randomUUID(), label: `Cámara · ${rows.current.length + 1}`,
      status: "queued", input: await capture(video),
    }]);
  }

  const canRetry = items.some((item) => item.status === "retry" || (item.status === "failed" && item.input));
  const canDiscard = items.some((item) => item.status === "failed" && !item.input && !item.verdict);
  const disabled = !target || processing || continuous;

  return (
    <div className="flex flex-col gap-4">
      {!target && <p role="status">Selecciona un lote abierto para registrar sus piezas.</p>}
      <label
        className="rounded-xl border border-dashed border-input-border p-4 text-sm"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!disabled) void addFiles(event.dataTransfer.files);
        }}
      >
        <span className="block font-medium">Elige o arrastra imágenes del lote</span>
        <span className="block text-muted-foreground">JPG o PNG de hasta 5 MB por imagen.</span>
        <input type="file" multiple accept={INSPECTION_IMAGE_TYPES} disabled={disabled} className="mt-2 block w-full"
          onChange={(event) => {
            if (event.currentTarget.files) void addFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" disabled={!target || processing} onClick={() => {
          if (cameraOpen) {
            setContinuous(false);
            onSessionChange(items.length > 0);
          }
          setCameraOpen(!cameraOpen);
        }}>{cameraOpen ? "Cerrar cámara del lote" : "Abrir cámara del lote"}</button>
        {cameraOpen && <button type="button" className="ui-button" disabled={!target || (processing && !continuous)}
          onClick={() => {
            setContinuous(!continuous);
            onSessionChange(!continuous || items.length > 0 || processing);
          }}
        >{continuous ? "Detener captura continua" : "Iniciar captura continua"}</button>}
      </div>
      {cameraOpen && <>
        <p className="text-sm text-muted-foreground">Deja el encuadre vacío al iniciar. Coloca una pieza quieta cada vez y retírala antes de la siguiente.</p>
        <Camera disabled={!target || processing} onError={onCameraError} batch={{ continuous, onCapture: addCapture }} />
      </>}
      {error && <p role="alert" className="text-defect">{error}</p>}
      <div role="status" aria-label="Resumen del lote" className="rounded-xl border border-border p-4 text-sm">
        <p>{processing ? "Procesando lote…" : continuous ? "Captura continua activa." : items.length ? "Resumen de la sesión" : "Lote sin piezas."}</p>
        <p>Registradas: {summary.registered} · OK: {summary.ok} · Defectuosas: {summary.defective} · Pendientes: {summary.queued} · Fallidas: {summary.failed}</p>
        {totals && decision && <p>Lote acumulado: {totals.ok} OK · {totals.defective} defectuosas ({percent(decision.defectRate)}) · Umbral de rechazo: {percent(totals.threshold)}</p>}
        {decision?.recommendation && summary.recommendation && !processing && !continuous
          ? <p className="font-semibold">Recomendación: {decision.recommendation === "REJECT" ? "Rechazar" : "Liberar"}</p>
          : items.length > 0 && <p>Resultado parcial. Completa el registro antes de decidir.</p>}
      </div>
      {items.length > 0 && <ul aria-label="Piezas del lote" className="max-h-80 space-y-2 overflow-auto">
        {items.map((item) => {
          const verdict = item.status === "saved" || item.status === "failed" ? item.verdict
            : item.status === "retry" ? item.pending : undefined;
          return <li key={item.id} className="break-words rounded-lg border border-border p-3 text-sm">
            <strong>{item.label}</strong>
            {verdict && <p>{verdict.predictedVerdict === "OK" ? "OK" : "Defectuosa"} · Confianza {percent(verdict.confidence)}</p>}
            {item.status === "saved"
              ? <Link className="underline" href={`/panel/inspecciones/${item.inspectionId}`}>Inspección registrada</Link>
              : <p>{item.status === "queued" ? "Pendiente de registrar" : item.message}</p>}
          </li>;
        })}
      </ul>}
      <div className="flex flex-wrap gap-2">
        {summary.registered > 0 && !totals && <button type="button" className="ui-button" disabled={disabled}
          onClick={() => void begin(async () => rows.current)}>Actualizar resumen</button>}
        {canRetry && <button type="button" className="ui-button" disabled={disabled} onClick={() => void begin(async () =>
          rows.current.map((item) => item.status === "failed" && item.input
            ? { id: item.id, label: item.label, status: "queued", input: item.input } : item),
          true,
        )}>Reintentar piezas fallidas</button>}
        {canDiscard && <button type="button" className="ui-button" disabled={disabled} onClick={() =>
          update(rows.current.filter((item) => item.status !== "failed" || item.input || item.verdict))
        }>Retirar archivos inválidos</button>}
        {items.length > 0 && <button type="button" className="ui-button" disabled={processing || continuous} onClick={() => {
          if (summary.failed > 0 && !window.confirm("Quedan piezas sin registrar. ¿Terminar esta sesión?")) return;
          update([]);
          destination.current = null;
          setTotals(null);
          setError("");
          onSessionChange(false);
        }}>Terminar sesión</button>}
      </div>
    </div>
  );
}
