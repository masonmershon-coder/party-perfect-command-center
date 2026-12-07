"use client";

import { ConfirmDialog } from "@/app/components/dashboard/confirm-dialog";
import { PageHeader } from "@/app/components/dashboard/page-header";
import {
  KIND_LABEL,
  STOP_STATUS_LABEL,
  addIsoDays,
  formatQty,
  mapLinks,
  statusPath,
  telHref,
  truckLabel,
  tulsaToday,
  type DeliveryAction,
  type DeliveryDayPayload,
  type DeliveryStop,
  type PhotoCaption,
  type StopKind,
  type StopStatus,
} from "@/lib/delivery";
import { formatTime } from "@/lib/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

const WHO_KEY = "pp-delivery-who";
const MODE_KEY = "pp-delivery-mode";

const modeListeners = new Set<() => void>();
const whoListeners = new Set<() => void>();

function notify(listeners: Set<() => void>) {
  listeners.forEach((listener) => listener());
}

function subscribeMode(listener: () => void) {
  modeListeners.add(listener);
  return () => modeListeners.delete(listener);
}

function subscribeWho(listener: () => void) {
  whoListeners.add(listener);
  return () => whoListeners.delete(listener);
}

function readMode(): "route" | "office" {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === "office" || saved === "route") return saved;
    if (window.matchMedia("(min-width: 1024px)").matches) return "office";
  } catch {
    // Private mode can block storage.
  }
  return "route";
}

function readWho(): string {
  try {
    return localStorage.getItem(WHO_KEY) || "";
  } catch {
    return "";
  }
}

function serverMode(): "route" | "office" {
  return "route";
}

function serverWho(): string {
  return "";
}

async function readPayload(response: Response): Promise<DeliveryDayPayload> {
  const text = await response.text();
  const body = text ? (JSON.parse(text) as { error?: string }) : {};
  if (!response.ok) {
    throw new Error(body.error || `Request failed (${response.status}).`);
  }
  return body as DeliveryDayPayload;
}

async function fetchDay(date: string): Promise<DeliveryDayPayload> {
  const response = await fetch(`/api/deliveries?date=${encodeURIComponent(date)}`, {
    credentials: "include",
  });
  return readPayload(response);
}

async function postAction(
  body: DeliveryAction & { viewDate: string },
): Promise<DeliveryDayPayload> {
  const response = await fetch("/api/deliveries", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readPayload(response);
}

function statusClass(status: StopStatus, active = false): string {
  if (status === "issue") {
    return active
      ? "border-red-500 bg-red-500 text-white"
      : "border-red-500/40 bg-red-500/10 text-red-600";
  }
  if (status === "delivered" || status === "picked_up") {
    return active
      ? "border-emerald-600 bg-emerald-600 text-white"
      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700";
  }
  if (active || (status !== "scheduled" && active)) {
    return "border-[var(--pp-accent)] bg-[var(--pp-accent)] text-white";
  }
  if (status === "scheduled") {
    return "border-[var(--pp-border)] bg-[var(--pp-bg)] text-[var(--pp-text-muted)]";
  }
  return "border-[var(--pp-accent)]/40 bg-[var(--pp-accent-soft)] text-[var(--pp-accent)]";
}

function Pill({
  children,
  className,
}: {
  children: React.ReactNode;
  className: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ${className}`}
    >
      {children}
    </span>
  );
}

async function compressForUpload(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || /heic|heif/.test(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const max = 1600;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((value) => resolve(value), "image/jpeg", 0.7),
    );
    bitmap.close();
    if (!blob) return file;
    return new File([blob], "stop.jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

function SignaturePad({
  existing,
  disabled,
  onSave,
  onClear,
}: {
  existing?: DeliveryStop["signature"];
  disabled?: boolean;
  onSave: (name: string, dataUrl: string) => void;
  onClear: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const moved = useRef(false);
  const [name, setName] = useState(existing?.name || "");

  function point(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(event.pointerId);
    const p = point(event);
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    drawing.current = true;
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const p = point(event);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    moved.current = true;
  }

  function clearCanvas() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    moved.current = false;
  }

  function save() {
    const canvas = canvasRef.current;
    if (!canvas || !moved.current) return;
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, copy.width, copy.height);
    ctx.drawImage(canvas, 0, 0);
    onSave(name.trim(), copy.toDataURL("image/png"));
  }

  if (existing) {
    return (
      <div className="mt-3 rounded-xl border border-[var(--pp-border)] bg-white p-2">
        <p className="px-1 text-xs font-medium text-neutral-700">
          Signed by {existing.name}
          {existing.signedAt ? ` · ${formatTime(existing.signedAt)}` : ""}
        </p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={existing.dataUrl}
          alt={`Signature of ${existing.name}`}
          className="mt-1 h-24 w-full object-contain"
        />
        <button
          type="button"
          disabled={disabled}
          onClick={onClear}
          className="mt-1 min-h-11 px-2 text-sm font-medium text-red-600"
        >
          Clear signature
        </button>
      </div>
    );
  }

  return (
    <div className="mt-3">
      <label className="block text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
        Customer name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="name"
          placeholder="Name of person on site"
          className="mt-1 min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base text-[var(--pp-text)]"
        />
      </label>
      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
        Sign in the box
      </p>
      <canvas
        ref={canvasRef}
        width={640}
        height={200}
        className="mt-1 h-32 w-full touch-none rounded-xl border border-[var(--pp-border)] bg-white"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={() => {
          drawing.current = false;
        }}
        onPointerLeave={() => {
          drawing.current = false;
        }}
      />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={clearCanvas}
          className="min-h-12 rounded-xl border border-[var(--pp-border)] text-sm font-semibold"
        >
          Clear
        </button>
        <button
          type="button"
          disabled={disabled || name.trim().length < 2}
          onClick={save}
          className="min-h-12 rounded-xl bg-[var(--pp-accent)] text-sm font-semibold text-white disabled:opacity-50"
        >
          Save signature
        </button>
      </div>
    </div>
  );
}

function ItemList({ stop }: { stop: DeliveryStop }) {
  if (stop.items.length === 0) {
    return (
      <p className="mt-3 text-sm text-[var(--pp-text-muted)]">No items listed.</p>
    );
  }
  return (
    <ul className="mt-3 space-y-1.5">
      {stop.items.map((item, index) => (
        <li key={`${item.name}-${index}`} className="flex gap-3 text-base text-[var(--pp-text)]">
          <span className="w-10 shrink-0 font-semibold tabular-nums">{formatQty(item.qty)}</span>
          <span>{item.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function DeliverySection() {
  const [date, setDate] = useState(tulsaToday);
  const mode = useSyncExternalStore(subscribeMode, readMode, serverMode);
  const who = useSyncExternalStore(subscribeWho, readWho, serverWho);
  const [truckView, setTruckView] = useState("");
  const [payload, setPayload] = useState<DeliveryDayPayload | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [extraCrew, setExtraCrew] = useState("");

  const applyPayload = useCallback((next: DeliveryDayPayload) => {
    setPayload((current) => {
      if (current && next.updatedAt < current.updatedAt) return current;
      return next;
    });
  }, []);

  const reload = useCallback(
    async (silent: boolean) => {
      if (!date) return;
      try {
        const next = await fetchDay(date);
        applyPayload(next);
        if (!silent) setError("");
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : "Could not load the board.");
        }
      }
    },
    [applyPayload, date],
  );

  useEffect(() => {
    if (!date) return;
    let cancel = false;
    void (async () => {
      try {
        const next = await fetchDay(date);
        if (!cancel) {
          setPayload(next);
          setError("");
        }
      } catch (err) {
        if (!cancel) {
          setError(err instanceof Error ? err.message : "Could not load the board.");
        }
      }
    })();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload(true);
    }, 12000);
    return () => {
      cancel = true;
      window.clearInterval(timer);
    };
  }, [date, reload]);

  async function run(action: DeliveryAction): Promise<boolean> {
    if (!date) return false;
    setPending(true);
    setError("");
    try {
      const next = await postAction({ ...action, viewDate: date });
      applyPayload(next);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
      return false;
    } finally {
      setPending(false);
    }
  }

  function chooseWho(name: string) {
    setTruckView("");
    try {
      localStorage.setItem(WHO_KEY, name);
    } catch {
      // ignore
    }
    notify(whoListeners);
  }

  function chooseMode(next: "route" | "office") {
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // ignore
    }
    notify(modeListeners);
  }

  const stops = useMemo(() => payload?.stops ?? [], [payload]);
  const routeStops = useMemo(() => {
    const rows = truckView
      ? stops.filter((stop) => stop.truckId === truckView)
      : who
        ? stops.filter((stop) =>
            stop.crew.some((name) => name.toLowerCase() === who.toLowerCase()),
          )
        : [];
    return [...rows].sort((a, b) => {
      const truck = (a.truckId || "zzz").localeCompare(b.truckId || "zzz");
      if (truck) return truck;
      return a.sortOrder - b.sortOrder;
    });
  }, [stops, truckView, who]);

  const issueCount = stops.filter((stop) => stop.status === "issue" || stop.issues.length > 0).length;
  const finished = stops.filter(
    (stop) => stop.status === "delivered" || stop.status === "picked_up",
  ).length;

  async function onPhoto(stopId: string, file: File | undefined, caption: PhotoCaption) {
    if (!file || !date) return;
    setPending(true);
    setError("");
    try {
      const body = new FormData();
      body.set("file", await compressForUpload(file));
      body.set("stopId", stopId);
      body.set("caption", caption);
      const response = await fetch("/api/deliveries/photos", {
        method: "POST",
        credentials: "include",
        body,
      });
      const text = await response.text();
      const parsed = text ? (JSON.parse(text) as { error?: string }) : {};
      if (!response.ok) throw new Error(parsed.error || "Photo upload failed.");
      await reload(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Photo upload failed.");
    } finally {
      setPending(false);
    }
  }

  if (!payload) {
    return (
      <div>
        <PageHeader eyebrow="Warehouse" title="Deliveries" />
        <p className="text-sm text-[var(--pp-text-muted)]">
          {error || "Loading today's route…"}
        </p>
      </div>
    );
  }

  const porJobs = stops.filter((stop) => stop.source === "por").length;

  return (
    <div>
      <PageHeader
        eyebrow="Warehouse"
        title="Deliveries"
        description="Office assigns the truck and the stop order. Drivers run the route from their phone."
      />

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-[var(--pp-text-muted)]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--pp-accent)]">
          <span className="h-2 w-2 rounded-full bg-[var(--pp-accent)]" />
          Live
        </span>
        <span>
          {stops.length} stops · {finished} done
          {issueCount > 0 ? ` · ${issueCount} with an issue` : ""}
        </span>
        {payload.updatedAt && payload.updatedAt !== new Date(0).toISOString() && (
          <span>Updated {formatTime(payload.updatedAt)}</span>
        )}
      </div>

      <div className="mb-3 flex items-center gap-2">
        <button
          type="button"
          aria-label="Previous day"
          onClick={() => setDate(addIsoDays(date, -1))}
          className="min-h-12 min-w-12 rounded-xl border border-[var(--pp-border)] text-lg"
        >
          ‹
        </button>
        <input
          type="date"
          value={date}
          onChange={(event) => event.target.value && setDate(event.target.value)}
          className="min-h-12 flex-1 rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base text-[var(--pp-text)]"
        />
        <button
          type="button"
          aria-label="Next day"
          onClick={() => setDate(addIsoDays(date, 1))}
          className="min-h-12 min-w-12 rounded-xl border border-[var(--pp-border)] text-lg"
        >
          ›
        </button>
        <button
          type="button"
          onClick={() => setDate(tulsaToday())}
          className="min-h-12 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold"
        >
          Today
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-pressed={mode === "route"}
          onClick={() => chooseMode("route")}
          className={`min-h-12 rounded-xl text-sm font-semibold ${
            mode === "route"
              ? "bg-[var(--pp-accent)] text-white"
              : "border border-[var(--pp-border)] text-[var(--pp-text)]"
          }`}
        >
          My route
        </button>
        <button
          type="button"
          aria-pressed={mode === "office"}
          onClick={() => chooseMode("office")}
          className={`min-h-12 rounded-xl text-sm font-semibold ${
            mode === "office"
              ? "bg-[var(--pp-accent)] text-white"
              : "border border-[var(--pp-border)] text-[var(--pp-text)]"
          }`}
        >
          Office board
        </button>
      </div>

      {error && (
        <p className="mb-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}

      {mode === "route" ? (
        <RouteView
          who={who}
          crew={payload.crew}
          trucks={payload.trucks}
          truckView={truckView}
          stops={routeStops}
          pending={pending}
          onWho={chooseWho}
          onTruckView={setTruckView}
          onStatus={(id, status) => void run({ action: "status", id, status, by: who })}
          onIssue={(id, input) =>
            void run({ action: "issue", id, ...input, by: who })
          }
          onDriverNote={(id, driverNote) => void run({ action: "patch", id, driverNote })}
          onSignature={(id, name, dataUrl) =>
            void run({ action: "signature", id, name, dataUrl })
          }
          onClearSignature={(id) => void run({ action: "clear-signature", id })}
          onPhoto={onPhoto}
          onRemovePhoto={(id, photoId) => {
            setPending(true);
            void fetch(
              `/api/deliveries/photos?stopId=${encodeURIComponent(id)}&photoId=${encodeURIComponent(photoId)}`,
              { method: "DELETE", credentials: "include" },
            )
              .then(() => reload(true))
              .catch(() => setError("Could not remove that photo."))
              .finally(() => setPending(false));
          }}
        />
      ) : (
        <OfficeView
          date={date}
          payload={payload}
          stops={stops}
          pending={pending}
          openId={openId}
          extraCrew={extraCrew}
          porJobs={porJobs}
          onOpen={setOpenId}
          onExtraCrew={setExtraCrew}
          onRun={(action) => run(action)}
          onRemove={setRemoveId}
          onPhoto={onPhoto}
        />
      )}

      <ConfirmDialog
        open={Boolean(removeId)}
        title="Remove this stop?"
        message="It leaves the board for this day. A Point of Rental contract will not come back on the next sync."
        confirmLabel="Remove"
        onCancel={() => setRemoveId(null)}
        onConfirm={() => {
          const id = removeId;
          setRemoveId(null);
          if (id) void run({ action: "remove", id });
        }}
      />
    </div>
  );
}

function RouteView({
  who,
  crew,
  trucks,
  truckView,
  stops,
  pending,
  onWho,
  onTruckView,
  onStatus,
  onIssue,
  onDriverNote,
  onSignature,
  onClearSignature,
  onPhoto,
  onRemovePhoto,
}: {
  who: string;
  crew: string[];
  trucks: { id: string; label: string }[];
  truckView: string;
  stops: DeliveryStop[];
  pending: boolean;
  onWho: (name: string) => void;
  onTruckView: (id: string) => void;
  onStatus: (id: string, status: StopStatus) => void;
  onIssue: (
    id: string,
    input: { itemName: string; kind: "missing" | "damaged"; qty: number; note: string },
  ) => void;
  onDriverNote: (id: string, note: string) => void;
  onSignature: (id: string, name: string, dataUrl: string) => void;
  onClearSignature: (id: string) => void;
  onPhoto: (id: string, file: File | undefined, caption: PhotoCaption) => void;
  onRemovePhoto: (id: string, photoId: string) => void;
}) {
  const names = who && !crew.includes(who) ? [who, ...crew] : crew;
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
        Who&apos;s driving?
      </p>
      <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
        {names.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => onWho(name)}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${
              who === name && !truckView
                ? "bg-[var(--pp-accent)] text-white"
                : "border border-[var(--pp-border)] text-[var(--pp-text)]"
            }`}
          >
            {name}
          </button>
        ))}
      </div>
      <label className="mb-4 block text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
        View a truck
        <select
          value={truckView}
          onChange={(event) => onTruckView(event.target.value)}
          className="mt-1 min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base text-[var(--pp-text)]"
        >
          <option value="">My stops</option>
          {trucks.map((truck) => (
            <option key={truck.id} value={truck.id}>
              {truck.label}
            </option>
          ))}
        </select>
      </label>

      {stops.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--pp-border)] px-4 py-8 text-center">
          <p className="text-base font-medium text-[var(--pp-text)]">
            {truckView
              ? `Nothing on ${truckLabel(truckView)} today.`
              : who
                ? `Nothing assigned to ${who} today.`
                : "Tap your name to see your stops."}
          </p>
          <p className="mt-2 text-sm text-[var(--pp-text-muted)]">
            If the office assigned the truck but not your name, pick the truck above.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {stops.map((stop, index) => (
            <StopWorkCard
              key={stop.id}
              stop={stop}
              index={index + 1}
              total={stops.length}
              pending={pending}
              onStatus={onStatus}
              onIssue={onIssue}
              onDriverNote={onDriverNote}
              onSignature={onSignature}
              onClearSignature={onClearSignature}
              onPhoto={onPhoto}
              onRemovePhoto={onRemovePhoto}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function StopWorkCard({
  stop,
  index,
  total,
  pending,
  onStatus,
  onIssue,
  onDriverNote,
  onSignature,
  onClearSignature,
  onPhoto,
  onRemovePhoto,
}: {
  stop: DeliveryStop;
  index: number;
  total: number;
  pending: boolean;
  onStatus: (id: string, status: StopStatus) => void;
  onIssue: (
    id: string,
    input: { itemName: string; kind: "missing" | "damaged"; qty: number; note: string },
  ) => void;
  onDriverNote: (id: string, note: string) => void;
  onSignature: (id: string, name: string, dataUrl: string) => void;
  onClearSignature: (id: string) => void;
  onPhoto: (id: string, file: File | undefined, caption: PhotoCaption) => void;
  onRemovePhoto: (id: string, photoId: string) => void;
}) {
  const [caption, setCaption] = useState<PhotoCaption>("site");
  const [issueKind, setIssueKind] = useState<"missing" | "damaged">("missing");
  const [issueItem, setIssueItem] = useState("");
  const [issueQty, setIssueQty] = useState("1");
  const [issueNote, setIssueNote] = useState("");
  const [note, setNote] = useState(stop.driverNote);
  const noteDirty = useRef(false);
  const links = stop.address.trim().length > 3 ? mapLinks(stop.address) : null;
  const call = telHref(stop.phone);

  useEffect(() => {
    if (!noteDirty.current) setNote(stop.driverNote);
  }, [stop.driverNote, stop.id]);

  return (
    <article className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
            Stop {index} of {total} · {KIND_LABEL[stop.kind]}
            {stop.windowLabel ? ` · ${stop.windowLabel}` : ""}
          </p>
          <h3 className="mt-1 text-lg font-semibold leading-tight text-[var(--pp-text)]">
            {stop.customerName}
          </h3>
          <p className="mt-1 text-xs text-[var(--pp-text-muted)]">
            {truckLabel(stop.truckId)}
            {stop.crew.length > 0 ? ` · ${stop.crew.join(", ")}` : ""}
          </p>
        </div>
        <Pill className={statusClass(stop.status)}>{STOP_STATUS_LABEL[stop.status]}</Pill>
      </div>

      {links ? (
        <>
          <p className="mt-3 text-sm leading-5 text-[var(--pp-text)]">{stop.address}</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <a
              href={links.apple}
              className="flex min-h-12 items-center justify-center rounded-xl bg-[var(--pp-accent)] px-2 text-center text-sm font-semibold text-white"
            >
              Apple Maps
            </a>
            <a
              href={links.google}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-12 items-center justify-center rounded-xl border border-[var(--pp-border)] px-2 text-center text-sm font-semibold"
            >
              Google Maps
            </a>
          </div>
        </>
      ) : (
        <p className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
          Needs an address before this stop can open in maps.
        </p>
      )}

      {call && (
        <a
          href={call}
          className="mt-2 flex min-h-12 items-center justify-center rounded-xl border border-[var(--pp-border)] text-sm font-semibold"
        >
          Call {stop.phone}
        </a>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2">
        {statusPath(stop.kind).map((status) => (
          <button
            key={status}
            type="button"
            disabled={pending}
            onClick={() => onStatus(stop.id, status)}
            className={`min-h-12 rounded-xl border px-2 text-sm font-semibold ${statusClass(
              status,
              stop.status === status,
            )}`}
          >
            {STOP_STATUS_LABEL[status]}
          </button>
        ))}
      </div>
      {stop.status !== "scheduled" && (
        <button
          type="button"
          disabled={pending}
          onClick={() => onStatus(stop.id, "scheduled")}
          className="mt-2 min-h-10 text-sm text-[var(--pp-text-muted)] underline"
        >
          Reset to scheduled
        </button>
      )}

      <ItemList stop={stop} />
      {stop.notes && (
        <p className="mt-3 whitespace-pre-wrap rounded-xl bg-[var(--pp-bg)] px-3 py-2 text-sm leading-5 text-[var(--pp-text)]">
          {stop.notes}
        </p>
      )}

      <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
        Note from the truck
        <textarea
          value={note}
          rows={2}
          onChange={(event) => {
            noteDirty.current = true;
            setNote(event.target.value);
          }}
          onBlur={() => {
            noteDirty.current = false;
            if (note !== stop.driverNote) onDriverNote(stop.id, note);
          }}
          placeholder="Gate code, where you staged it, anything the office should know"
          className="mt-1 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2 text-base text-[var(--pp-text)]"
        />
      </label>

      {stop.issues.length > 0 && (
        <ul className="mt-3 space-y-1">
          {stop.issues.map((issue) => (
            <li
              key={issue.id}
              className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700"
            >
              {issue.kind === "missing" ? "Missing" : "Damaged"} {formatQty(issue.qty)}{" "}
              {issue.itemName}
              {issue.note ? ` — ${issue.note}` : ""}
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-3 rounded-xl border border-[var(--pp-border)] p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!issueItem.trim()) return;
          onIssue(stop.id, {
            itemName: issueItem.trim(),
            kind: issueKind,
            qty: Number(issueQty) || 1,
            note: issueNote.trim(),
          });
          setIssueItem("");
          setIssueNote("");
          setIssueQty("1");
        }}
      >
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
          Missing or damaged
        </p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setIssueKind("missing")}
            className={`min-h-11 rounded-xl text-sm font-semibold ${
              issueKind === "missing"
                ? "bg-red-600 text-white"
                : "border border-[var(--pp-border)]"
            }`}
          >
            Missing
          </button>
          <button
            type="button"
            onClick={() => setIssueKind("damaged")}
            className={`min-h-11 rounded-xl text-sm font-semibold ${
              issueKind === "damaged"
                ? "bg-red-600 text-white"
                : "border border-[var(--pp-border)]"
            }`}
          >
            Damaged
          </button>
        </div>
        <input
          value={issueItem}
          onChange={(event) => setIssueItem(event.target.value)}
          placeholder="Item name"
          className="mt-2 min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
        />
        <div className="mt-2 flex gap-2">
          <input
            value={issueQty}
            onChange={(event) => setIssueQty(event.target.value)}
            inputMode="decimal"
            aria-label="Quantity"
            className="min-h-12 w-20 rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
          />
          <input
            value={issueNote}
            onChange={(event) => setIssueNote(event.target.value)}
            placeholder="What happened"
            className="min-h-12 flex-1 rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
          />
        </div>
        <button
          type="submit"
          disabled={pending || !issueItem.trim()}
          className="mt-2 min-h-12 w-full rounded-xl border border-red-500/40 text-sm font-semibold text-red-600 disabled:opacity-50"
        >
          Report it
        </button>
      </form>

      <div className="mt-3">
        <div className="flex gap-2 overflow-x-auto">
          {(
            [
              ["site", "Site"],
              ["setup", "Setup"],
              ["damage", "Damage"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setCaption(value)}
              className={`min-h-10 shrink-0 rounded-full px-3 text-sm ${
                caption === value
                  ? "bg-[var(--pp-accent)] text-white"
                  : "border border-[var(--pp-border)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="mt-2 flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-dashed border-[var(--pp-border)] text-sm font-semibold">
          Add photo
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              onPhoto(stop.id, file, caption);
            }}
          />
        </label>
        {stop.photos.length > 0 && (
          <div className="mt-2 grid grid-cols-3 gap-2">
            {stop.photos.map((photo) => (
              <figure key={photo.id} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/deliveries/photos/${photo.id}`}
                  alt={photo.caption}
                  className="h-24 w-full rounded-lg object-cover"
                />
                <button
                  type="button"
                  aria-label="Remove photo"
                  onClick={() => onRemovePhoto(stop.id, photo.id)}
                  className="absolute right-1 top-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white"
                >
                  ✕
                </button>
              </figure>
            ))}
          </div>
        )}
      </div>

      <SignaturePad
        existing={stop.signature}
        disabled={pending}
        onSave={(name, dataUrl) => onSignature(stop.id, name, dataUrl)}
        onClear={() => onClearSignature(stop.id)}
      />
    </article>
  );
}

function OfficeView({
  date,
  payload,
  stops,
  pending,
  openId,
  extraCrew,
  porJobs,
  onOpen,
  onExtraCrew,
  onRun,
  onRemove,
  onPhoto,
}: {
  date: string;
  payload: DeliveryDayPayload;
  stops: DeliveryStop[];
  pending: boolean;
  openId: string | null;
  extraCrew: string;
  porJobs: number;
  onOpen: (id: string | null) => void;
  onExtraCrew: (value: string) => void;
  onRun: (action: DeliveryAction) => Promise<boolean>;
  onRemove: (id: string) => void;
  onPhoto: (id: string, file: File | undefined, caption: PhotoCaption) => void;
}) {
  const por = payload.por;
  const groups = [
    {
      id: "",
      label: "Unassigned",
      rows: stops.filter((stop) => !stop.truckId),
    },
    ...payload.trucks.map((truck) => ({
      id: truck.id,
      label: truck.label,
      rows: stops.filter((stop) => stop.truckId === truck.id),
    })),
  ].filter((group) => group.rows.length > 0);

  const waiting = payload.candidates.filter((row) => !row.onBoard);

  return (
    <div className="space-y-4">
      <p className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2 text-sm leading-5 text-[var(--pp-text-muted)]">
        Point of Rental shows {por.firmOutLines} firm item lines going out
        {por.firmOutQty ? ` (${formatQty(por.firmOutQty)} pieces)` : ""} and{" "}
        {por.firmBackLines} coming back
        {por.syncedAt ? ` · sync ${formatTime(por.syncedAt)}` : ""}.{" "}
        {porJobs > 0
          ? `${porJobs} contract stops on this day came from POR.`
          : "That feed has quantities, not street addresses. Pull a showroom quote or add the stop."}
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => onRun({ action: "import-day", date })}
          className="min-h-12 flex-1 rounded-xl bg-[var(--pp-accent)] px-3 text-sm font-semibold text-white disabled:opacity-50"
        >
          Pull confirmed quotes
        </button>
      </div>

      <AddStopForm date={date} disabled={pending} onRun={onRun} />

      {stops.length === 0 && (
        <p className="text-sm text-[var(--pp-text-muted)]">
          No stops on this day yet.
        </p>
      )}

      {groups.map((group) => (
        <section key={group.id || "unassigned"}>
          <h3 className="mb-2 text-sm font-semibold text-[var(--pp-text)]">
            {group.label}
            <span className="ml-2 font-normal text-[var(--pp-text-muted)]">
              {group.rows.length}
            </span>
          </h3>
          {group.rows.length === 0 ? (
            <p className="text-sm text-[var(--pp-text-muted)]">Nothing waiting to assign.</p>
          ) : (
            <div className="space-y-2">
              {[...group.rows]
                .sort((a, b) => a.sortOrder - b.sortOrder)
                .map((stop, index, rows) => (
                  <OfficeCard
                    key={stop.id}
                    stop={stop}
                    trucks={payload.trucks}
                    crew={payload.crew}
                    open={openId === stop.id}
                    pending={pending}
                    extraCrew={extraCrew}
                    canUp={index > 0}
                    canDown={index < rows.length - 1}
                    onToggle={() => onOpen(openId === stop.id ? null : stop.id)}
                    onExtraCrew={onExtraCrew}
                    onRun={onRun}
                    onMove={(dir) => {
                      const ids = rows.map((row) => row.id);
                      const swap = index + dir;
                      const next = [...ids];
                      const hold = next[index];
                      next[index] = next[swap];
                      next[swap] = hold;
                      onRun({
                        action: "reorder",
                        date,
                        truckId: stop.truckId,
                        ids: next,
                      });
                    }}
                    onRemove={() => onRemove(stop.id)}
                    onPhoto={onPhoto}
                  />
                ))}
            </div>
          )}
        </section>
      ))}

      <section>
        <h3 className="mb-2 text-sm font-semibold text-[var(--pp-text)]">
          Showroom quotes this day
        </h3>
        {waiting.length === 0 ? (
          <p className="text-sm text-[var(--pp-text-muted)]">
            No extra quotes for this date. Confirmed quotes are pulled with the button above.
          </p>
        ) : (
          <ul className="space-y-2">
            {waiting.map((row) => (
              <li
                key={row.quoteId}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--pp-border)] px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{row.customerName}</p>
                  <p className="text-xs text-[var(--pp-text-muted)]">
                    {row.fulfillment === "delivery" ? "Delivery" : "Will-call"} · {row.quoteStatus} ·{" "}
                    {row.itemCount} items
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => onRun({ action: "import-quote", quoteId: row.quoteId })}
                  className="min-h-11 shrink-0 rounded-xl border border-[var(--pp-accent)] px-3 text-sm font-semibold text-[var(--pp-accent)]"
                >
                  Add
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function AddStopForm({
  date,
  disabled,
  onRun,
}: {
  date: string;
  disabled: boolean;
  onRun: (action: DeliveryAction) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<StopKind>("delivery");
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [windowLabel, setWindowLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [itemsText, setItemsText] = useState("");

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-12 w-full rounded-xl border border-dashed border-[var(--pp-border)] text-sm font-semibold"
      >
        Add a stop
      </button>
    );
  }

  return (
    <form
      className="space-y-2 rounded-2xl border border-[var(--pp-border)] p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onRun({
          action: "add",
          date,
          kind,
          customerName,
          phone,
          address,
          windowLabel,
          notes,
          itemsText,
        }).then((ok) => {
          if (!ok) return;
          setCustomerName("");
          setPhone("");
          setAddress("");
          setWindowLabel("");
          setNotes("");
          setItemsText("");
          setOpen(false);
        });
      }}
    >
      <div className="grid grid-cols-3 gap-2">
        {(["delivery", "pickup", "will_call"] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setKind(value)}
            className={`min-h-11 rounded-xl text-sm font-semibold ${
              kind === value
                ? "bg-[var(--pp-accent)] text-white"
                : "border border-[var(--pp-border)]"
            }`}
          >
            {KIND_LABEL[value]}
          </button>
        ))}
      </div>
      <input
        required
        value={customerName}
        onChange={(event) => setCustomerName(event.target.value)}
        placeholder="Customer"
        className="min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
      />
      <input
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
        placeholder="Phone"
        inputMode="tel"
        className="min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
      />
      <input
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        placeholder={kind === "will_call" ? "Shop address is filled in if you leave this blank" : "Street address"}
        className="min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
      />
      <input
        value={windowLabel}
        onChange={(event) => setWindowLabel(event.target.value)}
        placeholder="Time window, like 10–noon"
        className="min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
      />
      <textarea
        value={itemsText}
        onChange={(event) => setItemsText(event.target.value)}
        rows={3}
        placeholder={"Items, one per line\n10 60 inch rounds\n120 chairs"}
        className="w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2 text-base"
      />
      <textarea
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        rows={2}
        placeholder="Gate, contact on site, setup notes"
        className="w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2 text-base"
      />
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="min-h-12 rounded-xl border border-[var(--pp-border)] text-sm font-semibold"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={disabled || !customerName.trim()}
          className="min-h-12 rounded-xl bg-[var(--pp-accent)] text-sm font-semibold text-white disabled:opacity-50"
        >
          Save stop
        </button>
      </div>
    </form>
  );
}

function OfficeCard({
  stop,
  trucks,
  crew,
  open,
  pending,
  extraCrew,
  canUp,
  canDown,
  onToggle,
  onExtraCrew,
  onRun,
  onMove,
  onRemove,
  onPhoto,
}: {
  stop: DeliveryStop;
  trucks: { id: string; label: string }[];
  crew: string[];
  open: boolean;
  pending: boolean;
  extraCrew: string;
  canUp: boolean;
  canDown: boolean;
  onToggle: () => void;
  onExtraCrew: (value: string) => void;
  onRun: (action: DeliveryAction) => Promise<boolean>;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  onPhoto: (id: string, file: File | undefined, caption: PhotoCaption) => void;
}) {
  return (
    <article className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-3">
      <button type="button" onClick={onToggle} className="flex w-full items-start gap-2 text-left">
        <span className="mt-0.5 text-[var(--pp-text-muted)]">{open ? "▾" : "▸"}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <Pill className={statusClass(stop.status)}>{STOP_STATUS_LABEL[stop.status]}</Pill>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
              {KIND_LABEL[stop.kind]}
              {stop.windowLabel ? ` · ${stop.windowLabel}` : ""}
            </span>
          </span>
          <span className="mt-1 block text-base font-semibold text-[var(--pp-text)]">
            {stop.customerName}
          </span>
          <span className="mt-0.5 block truncate text-sm text-[var(--pp-text-muted)]">
            {stop.address || "Needs an address"}
            {stop.crew.length > 0 ? ` · ${stop.crew.join(", ")}` : ""}
          </span>
          {stop.issues.length > 0 && (
            <span className="mt-1 block text-sm font-medium text-red-600">
              {stop.issues.length} missing/damaged
            </span>
          )}
        </span>
      </button>

      {open && (
        <div className="mt-3 space-y-3 border-t border-[var(--pp-border)] pt-3">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!canUp || pending}
              onClick={() => onMove(-1)}
              className="min-h-12 rounded-xl border border-[var(--pp-border)] text-sm font-semibold disabled:opacity-40"
            >
              Move up
            </button>
            <button
              type="button"
              disabled={!canDown || pending}
              onClick={() => onMove(1)}
              className="min-h-12 rounded-xl border border-[var(--pp-border)] text-sm font-semibold disabled:opacity-40"
            >
              Move down
            </button>
          </div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
            Truck
            <select
              value={stop.truckId ?? ""}
              onChange={(event) =>
                onRun({
                  action: "patch",
                  id: stop.id,
                  truckId: event.target.value || null,
                })
              }
              className="mt-1 min-h-12 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base text-[var(--pp-text)]"
            >
              <option value="">Unassigned</option>
              {trucks.map((truck) => (
                <option key={truck.id} value={truck.id}>
                  {truck.label}
                </option>
              ))}
            </select>
          </label>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
              Crew
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {crew.map((name) => {
                const on = stop.crew.some((member) => member.toLowerCase() === name.toLowerCase());
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => {
                      const next = on
                        ? stop.crew.filter((member) => member.toLowerCase() !== name.toLowerCase())
                        : [...stop.crew, name];
                      onRun({ action: "patch", id: stop.id, crew: next });
                    }}
                    className={`min-h-10 rounded-full px-3 text-sm font-medium ${
                      on
                        ? "bg-[var(--pp-accent)] text-white"
                        : "border border-[var(--pp-border)]"
                    }`}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex gap-2">
              <input
                value={extraCrew}
                onChange={(event) => onExtraCrew(event.target.value)}
                placeholder="Add a name"
                className="min-h-12 flex-1 rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 text-base"
              />
              <button
                type="button"
                onClick={() => {
                  const name = extraCrew.trim();
                  if (!name) return;
                  onRun({ action: "patch", id: stop.id, crew: [...stop.crew, name] });
                  onExtraCrew("");
                }}
                className="min-h-12 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold"
              >
                Add
              </button>
            </div>
          </div>
          <Field
            label="Address"
            value={stop.address}
            onSave={(address) => onRun({ action: "patch", id: stop.id, address })}
          />
          <Field
            label="Phone"
            value={stop.phone}
            onSave={(phone) => onRun({ action: "patch", id: stop.id, phone })}
          />
          <Field
            label="Time window"
            value={stop.windowLabel}
            onSave={(windowLabel) => onRun({ action: "patch", id: stop.id, windowLabel })}
          />
          <Field
            label="Notes"
            value={stop.notes}
            multiline
            onSave={(notes) => onRun({ action: "patch", id: stop.id, notes })}
          />
          {stop.driverNote && (
            <p className="rounded-xl bg-[var(--pp-bg)] px-3 py-2 text-sm">
              <span className="font-semibold">From the truck: </span>
              {stop.driverNote}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            {statusPath(stop.kind).map((status) => (
              <button
                key={status}
                type="button"
                disabled={pending}
                onClick={() => onRun({ action: "status", id: stop.id, status, by: "office" })}
                className={`min-h-11 rounded-xl border text-sm font-semibold ${statusClass(
                  status,
                  stop.status === status,
                )}`}
              >
                {STOP_STATUS_LABEL[status]}
              </button>
            ))}
          </div>
          <ItemList stop={stop} />
          {stop.issues.map((issue) => (
            <p key={issue.id} className="text-sm text-red-600">
              {issue.kind === "missing" ? "Missing" : "Damaged"} {formatQty(issue.qty)}{" "}
              {issue.itemName}
              {issue.note ? ` — ${issue.note}` : ""}
              {issue.by ? ` (${issue.by})` : ""}
            </p>
          ))}
          {stop.photos.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {stop.photos.map((photo) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={photo.id}
                  src={`/api/deliveries/photos/${photo.id}`}
                  alt={photo.caption}
                  className="h-24 w-full rounded-lg object-cover"
                />
              ))}
            </div>
          )}
          <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-dashed border-[var(--pp-border)] text-sm font-semibold">
            Add photo
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                onPhoto(stop.id, file, "site");
              }}
            />
          </label>
          {stop.signature && (
            <div className="rounded-xl border border-[var(--pp-border)] bg-white p-2">
              <p className="text-xs text-neutral-700">
                Signed by {stop.signature.name}
                {stop.signature.signedAt ? ` · ${formatTime(stop.signature.signedAt)}` : ""}
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={stop.signature.dataUrl}
                alt={`Signature of ${stop.signature.name}`}
                className="mt-1 h-20 w-full object-contain"
              />
            </div>
          )}
          <p className="text-[11px] text-[var(--pp-text-muted)]">
            {stop.statusBy ? `${STOP_STATUS_LABEL[stop.status]} by ${stop.statusBy}` : STOP_STATUS_LABEL[stop.status]}
            {stop.statusAt ? ` · ${formatTime(stop.statusAt)}` : ""}
            {stop.source === "por" ? " · from Point of Rental" : ""}
            {stop.source === "quote" ? " · from a showroom quote" : ""}
          </p>
          <button
            type="button"
            onClick={onRemove}
            className="min-h-11 text-sm font-semibold text-red-600"
          >
            Remove stop
          </button>
        </div>
      )}
    </article>
  );
}

function Field({
  label,
  value,
  multiline,
  onSave,
}: {
  label: string;
  value: string;
  multiline?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setDraft(value);
  }, [value]);
  const className =
    "mt-1 w-full rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2 text-base text-[var(--pp-text)]";
  return (
    <label className="block text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]">
      {label}
      {multiline ? (
        <textarea
          value={draft}
          rows={2}
          onChange={(event) => {
            dirty.current = true;
            setDraft(event.target.value);
          }}
          onBlur={() => {
            dirty.current = false;
            if (draft !== value) onSave(draft);
          }}
          className={className}
        />
      ) : (
        <input
          value={draft}
          onChange={(event) => {
            dirty.current = true;
            setDraft(event.target.value);
          }}
          onBlur={() => {
            dirty.current = false;
            if (draft !== value) onSave(draft);
          }}
          className={`${className} min-h-12`}
        />
      )}
    </label>
  );
}
