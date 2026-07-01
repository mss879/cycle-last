"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeSizes } from "@/lib/sizing";

/* ------------------------------------------------------------------ */
/*  Minimal live ruler: camera in the background, one draggable ruler  */
/*  for the foot, and a zoom loupe for precise edge placement.         */
/* ------------------------------------------------------------------ */

type Point = { x: number; y: number };
type Which = "a" | "b";

const YELLOW = "#F3B300";
const YELLOW_EDGE = "#C98A00";
const INK = "#141414";
const GREEN = "#38E0A0";

// Real-world scale. With no reference object on screen there is nothing to
// derive true scale from, so this is a fixed estimate — the single place to
// wire a proper calibration if an accurate reading is needed later.
const MM_PER_PX = 0.9;

// Loupe (magnifier) geometry.
const LOUPE = 132;
const ZOOM = 2.6;

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clientToSvg(svg: SVGSVGElement, cx: number, cy: number): Point {
  const pt = svg.createSVGPoint();
  pt.x = cx;
  pt.y = cy;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

export default function RulerScanner() {
  const [ready, setReady] = useState(false);
  const [win, setWin] = useState({ w: 0, h: 0 });
  const [cameraError, setCameraError] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);

  const [footA, setFootA] = useState<Point>({ x: 0, y: 0 }); // heel
  const [footB, setFootB] = useState<Point>({ x: 0, y: 0 }); // toe
  const [drag, setDrag] = useState<Which | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<Which | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const touchedRef = useRef(false);
  const loupeRef = useRef<HTMLCanvasElement | null>(null);

  /* ---- viewport + default placement (tracks size until first touch) ---- */
  useEffect(() => {
    const layout = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setWin({ w, h });
      if (!touchedRef.current) {
        setFootA({ x: w * 0.5, y: h * 0.68 });
        setFootB({ x: w * 0.5, y: h * 0.34 });
      }
      setReady(true);
    };
    layout();
    window.addEventListener("resize", layout);
    return () => window.removeEventListener("resize", layout);
  }, []);

  /* ---- live camera ---- */
  useEffect(() => {
    if (photo) return;
    let cancelled = false;
    navigator.mediaDevices
      ?.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setCameraError(false);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      })
      .catch(() => setCameraError(true));
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [photo]);

  /* ---- measurement ---- */
  const footMm = useMemo(() => dist(footA, footB) * MM_PER_PX, [footA, footB]);
  const plausible = footMm >= 180 && footMm <= 360;
  const sizes = plausible ? computeSizes(footMm) : null;
  const cm = (footMm / 10).toFixed(1);

  const activePoint = drag === "a" ? footA : drag === "b" ? footB : null;

  /* ---- zoom loupe drawing ---- */
  const drawLoupe = useCallback(
    (sx: number, sy: number) => {
      const cvs = loupeRef.current;
      if (!cvs) return;
      const ctx = cvs.getContext("2d");
      if (!ctx) return;

      const src: HTMLVideoElement | HTMLImageElement | null = photo
        ? imgRef.current
        : videoRef.current;
      const vw = photo
        ? imgRef.current?.naturalWidth
        : videoRef.current?.videoWidth;
      const vh = photo
        ? imgRef.current?.naturalHeight
        : videoRef.current?.videoHeight;

      ctx.clearRect(0, 0, LOUPE, LOUPE);
      if (src && vw && vh && win.w) {
        // Map screen point -> source pixel for an object-cover background.
        const scale = Math.max(win.w / vw, win.h / vh);
        const offX = (win.w - vw * scale) / 2;
        const offY = (win.h - vh * scale) / 2;
        const srcX = (sx - offX) / scale;
        const srcY = (sy - offY) / scale;
        const region = LOUPE / ZOOM / scale; // source px shown in the loupe
        ctx.drawImage(
          src,
          srcX - region / 2,
          srcY - region / 2,
          region,
          region,
          0,
          0,
          LOUPE,
          LOUPE,
        );
      } else {
        ctx.fillStyle = "#0b0f14";
        ctx.fillRect(0, 0, LOUPE, LOUPE);
      }

      // crosshair
      ctx.strokeStyle = GREEN;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(LOUPE / 2, 0);
      ctx.lineTo(LOUPE / 2, LOUPE);
      ctx.moveTo(0, LOUPE / 2);
      ctx.lineTo(LOUPE, LOUPE / 2);
      ctx.stroke();
    },
    [photo, win],
  );

  // Redraw the loupe whenever the active endpoint moves.
  useEffect(() => {
    if (!drag || !activePoint) return;
    let raf = requestAnimationFrame(function loop() {
      drawLoupe(activePoint.x, activePoint.y);
      raf = requestAnimationFrame(loop); // keep live video sharp
    });
    return () => cancelAnimationFrame(raf);
  }, [drag, activePoint, drawLoupe]);

  /* ---- dragging ---- */
  const begin = useCallback((e: React.PointerEvent, which: Which) => {
    e.stopPropagation();
    touchedRef.current = true;
    dragRef.current = which;
    setDrag(which);
    svgRef.current?.setPointerCapture(e.pointerId);
  }, []);

  const move = useCallback(
    (e: React.PointerEvent) => {
      const which = dragRef.current;
      const svg = svgRef.current;
      if (!which || !svg) return;
      const p = clientToSvg(svg, e.clientX, e.clientY);
      p.x = clamp(p.x, 0, win.w);
      p.y = clamp(p.y, 0, win.h);
      (which === "a" ? setFootA : setFootB)(p);
    },
    [win],
  );

  const end = useCallback((e: React.PointerEvent) => {
    dragRef.current = null;
    setDrag(null);
    svgRef.current?.releasePointerCapture?.(e.pointerId);
  }, []);

  const onFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => setPhoto(r.result as string);
    r.readAsDataURL(f);
  }, []);

  // Loupe screen position: above the finger, flipped below when near the top.
  const loupePos = activePoint
    ? {
        left: clamp(activePoint.x - LOUPE / 2, 8, Math.max(8, win.w - LOUPE - 8)),
        top:
          activePoint.y > LOUPE + 80
            ? activePoint.y - LOUPE - 56
            : activePoint.y + 56,
      }
    : null;

  return (
    <div className="fixed inset-0 overflow-hidden bg-black text-white select-none">
      {/* background */}
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={photo}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <video
          ref={videoRef}
          playsInline
          muted
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}

      {/* ruler overlay */}
      {ready && (
        <svg
          ref={svgRef}
          className="absolute inset-0 h-full w-full touch-none"
          style={{ touchAction: "none" }}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <FootRuler a={footA} b={footB} mm={footMm} />
          <Handle
            p={footA}
            active={drag === "a"}
            onDown={(e) => begin(e, "a")}
          />
          <Handle
            p={footB}
            active={drag === "b"}
            onDown={(e) => begin(e, "b")}
          />
        </svg>
      )}

      {/* zoom loupe */}
      {drag && loupePos && (
        <canvas
          ref={loupeRef}
          width={LOUPE}
          height={LOUPE}
          className="pointer-events-none absolute z-10"
          style={{
            left: loupePos.left,
            top: loupePos.top,
            width: LOUPE,
            height: LOUPE,
            borderRadius: "50%",
            border: `3px solid ${GREEN}`,
            boxShadow: "0 6px 20px rgba(0,0,0,0.5)",
          }}
        />
      )}

      {/* reading */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center pt-[max(env(safe-area-inset-top),18px)]">
        <div
          className="flex items-end gap-1 leading-none"
          style={{ textShadow: "0 2px 12px rgba(0,0,0,0.75)" }}
        >
          <span className="text-[68px] font-semibold tabular-nums tracking-tight">
            {cm}
          </span>
          <span className="mb-3.5 text-2xl font-medium text-white/85">cm</span>
        </div>
        {sizes && (
          <div
            className="mt-1 rounded-full px-4 py-1 text-sm font-bold text-black"
            style={{ background: GREEN }}
          >
            EU {sizes.eu}
            <span className="ml-2 font-medium text-black/60">
              UK {sizes.ukMen} · US {sizes.usMen}
            </span>
          </div>
        )}
      </div>

      {/* camera fallback */}
      {cameraError && !photo && (
        <button
          onClick={() => fileRef.current?.click()}
          className="absolute inset-x-8 top-1/2 -translate-y-1/2 rounded-2xl bg-white/10 px-6 py-5 text-center text-sm text-white/85 backdrop-blur"
        >
          Camera unavailable. Tap to choose a photo of your foot instead.
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={onFile}
      />
    </div>
  );
}

/* ---- the yellow tape-measure ruler ---- */
function FootRuler({ a, b, mm }: { a: Point; b: Point; mm: number }) {
  const [p0, p1] = a.x <= b.x ? [a, b] : [b, a];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 6) return null;

  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  const bandW = 30;
  const over = 10;
  const cm = Math.max(mm / 10, 0.1);
  const pxPerCm = len / cm;
  const nCm = Math.floor(cm);

  const majors: number[] = [];
  const minors: number[] = [];
  for (let i = 0; i <= nCm; i++) majors.push(i);
  for (let v = 0.5; v <= cm; v += 1) minors.push(v);

  return (
    <g transform={`translate(${p0.x} ${p0.y}) rotate(${ang})`}>
      <rect
        x={-over}
        y={-bandW / 2}
        width={len + over * 2}
        height={bandW}
        rx={6}
        fill={YELLOW}
        stroke={YELLOW_EDGE}
        strokeWidth={1.5}
        opacity={0.95}
      />
      {minors.map((v) => (
        <line
          key={`mn${v}`}
          x1={v * pxPerCm}
          y1={-bandW / 2}
          x2={v * pxPerCm}
          y2={-bandW / 2 + 8}
          stroke={INK}
          strokeWidth={1}
        />
      ))}
      {majors.map((v) => (
        <g key={`mj${v}`}>
          <line
            x1={v * pxPerCm}
            y1={-bandW / 2}
            x2={v * pxPerCm}
            y2={-bandW / 2 + 13}
            stroke={INK}
            strokeWidth={1.6}
          />
          {v > 0 && (
            <text
              x={v * pxPerCm}
              y={bandW * 0.16}
              fill={INK}
              fontSize={10}
              fontWeight={700}
              textAnchor="middle"
            >
              {v}
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

function Handle({
  p,
  active,
  onDown,
}: {
  p: Point;
  active: boolean;
  onDown: (e: React.PointerEvent) => void;
}) {
  return (
    <g onPointerDown={onDown} style={{ cursor: "grab" }}>
      <circle cx={p.x} cy={p.y} r={30} fill="transparent" />
      {active && (
        <circle cx={p.x} cy={p.y} r={22} fill="none" stroke={GREEN} strokeWidth={3} />
      )}
      <circle cx={p.x} cy={p.y} r={9} fill="#fff" stroke={INK} strokeWidth={2.5} />
    </g>
  );
}
