"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { loadInspectionContext } from "@/app/panel/inspeccion/actions";
import type { ManualInspectionContext } from "@/lib/inspections/service";

/**
 * Registro de la inspección manual (HU35-T02 y T03): elegir lote y turno, y
 * mostrar si la inspección quedó guardada. Los mensajes usan aria-live en lugar
 * de role="status"/"alert" para no competir con el estado del modelo y con los
 * errores de la imagen.
 */

export type ContextState =
  | { status: "loading" }
  | { status: "ready"; context: ManualInspectionContext }
  | { status: "error"; message: string };

export type SaveState =
  | { status: "idle" }
  | { status: "waiting" }
  | { status: "saving" }
  | { status: "saved"; id: string }
  | { status: "error"; message: string; retryable: boolean };

const BATCH_KEY = "rikuydeep-inspeccion-lote";

function remembered(): string {
  try {
    return window.localStorage.getItem(BATCH_KEY) ?? "";
  } catch {
    return "";
  }
}

function remember(batchId: string) {
  try {
    window.localStorage.setItem(BATCH_KEY, batchId);
  } catch {
    // Sin almacenamiento local: solo se pierde la preferencia.
  }
}

/** Lote y turno elegidos, con el lote recordado en este equipo si sigue abierto. */
export function useInspectionTarget() {
  const [state, setState] = useState<ContextState>({ status: "loading" });
  const [batchId, setBatchId] = useState("");
  const [shiftId, setShiftId] = useState("");

  const refresh = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const result = await loadInspectionContext();
      if (!result.ok) {
        setState({ status: "error", message: result.message });
        return;
      }
      const { batches } = result.data;
      setState({ status: "ready", context: result.data });
      setBatchId((current) => {
        const preferred = current || remembered();
        if (batches.some((b) => b.id === preferred)) return preferred;
        return batches.length === 1 ? batches[0].id : "";
      });
      setShiftId((current) => (result.data.shifts.some((s) => s.id === current) ? current : ""));
    } catch {
      setState({ status: "error", message: "No se pudieron cargar los lotes. Comprueba la conexión." });
    }
  }, []);

  useEffect(() => {
    // Carga inicial de los lotes; refresh() solo actualiza estado tras la respuesta.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const chooseBatch = useCallback((id: string) => {
    setBatchId(id);
    if (id) remember(id);
  }, []);

  return { state, batchId, shiftId, chooseBatch, chooseShift: setShiftId, refresh };
}

export function TargetPicker({
  state,
  batchId,
  shiftId,
  disabled,
  onBatch,
  onShift,
  onRefresh,
}: {
  state: ContextState;
  batchId: string;
  shiftId: string;
  disabled: boolean;
  onBatch: (id: string) => void;
  onShift: (id: string) => void;
  onRefresh: () => void;
}) {
  if (state.status === "loading") {
    return <p className="text-sm text-muted-foreground">Cargando lotes y turnos…</p>;
  }
  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <p className="text-defect">{state.message}</p>
        <button type="button" className="ui-button" onClick={onRefresh}>
          Volver a cargar
        </button>
      </div>
    );
  }
  const { batches, shifts, activeShiftId } = state.context;
  if (batches.length === 0) {
    return (
      <p className="rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm">
        No hay lotes abiertos en tu planta. Puedes inspeccionar, pero para registrar la inspección un
        administrador debe abrir un lote en <a href="/panel/catalogos" className="underline">Catálogos</a>.{" "}
        <button type="button" className="font-medium underline" onClick={onRefresh}>
          Actualizar
        </button>
      </p>
    );
  }
  const activeName = shifts.find((s) => s.id === activeShiftId)?.name;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Lote
        <select
          className="ui-input"
          value={batchId}
          disabled={disabled}
          onChange={(event) => onBatch(event.target.value)}
        >
          <option value="">Elige el lote…</option>
          {batches.map((batch) => (
            <option key={batch.id} value={batch.id}>
              {batch.code} · molde {batch.mold} · {batch.part}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Turno
        <select
          className="ui-input"
          value={shiftId}
          disabled={disabled}
          onChange={(event) => onShift(event.target.value)}
        >
          <option value="">{activeName ? `Automático (ahora: ${activeName})` : "Automático por la hora"}</option>
          {shifts.map((shift) => (
            <option key={shift.id} value={shift.id}>
              {shift.name} · {shift.start}–{shift.end}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function SaveStatus({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  let content: React.ReactNode = null;
  if (state.status === "waiting") {
    content = <p className="text-sm text-warning">Elige el lote para registrar esta inspección.</p>;
  } else if (state.status === "saving") {
    content = <p className="text-sm text-primary">Guardando la foto y registrando la inspección…</p>;
  } else if (state.status === "saved") {
    content = (
      <p className="text-sm text-ok">
        Inspección registrada.{" "}
        <Link href={`/panel/inspecciones/${state.id}`} className="font-medium underline">
          Ver detalle
        </Link>
      </p>
    );
  } else if (state.status === "error") {
    content = (
      <div className="flex flex-col gap-3 rounded-lg border border-defect/40 bg-defect/5 px-4 py-3 text-sm text-defect">
        <p>
          <span className="font-semibold">No se registró la inspección.</span> {state.message}
        </p>
        {state.retryable ? (
          <button type="button" className="ui-button self-start" onClick={onRetry}>
            Reintentar registro
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div aria-live="polite" data-testid="registro" data-state={state.status}>
      {content}
    </div>
  );
}
