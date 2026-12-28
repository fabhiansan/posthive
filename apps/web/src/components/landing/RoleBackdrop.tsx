import { useId, type CSSProperties } from "react";
import styles from "./GetStartedSection.module.css";

export type GetStartedRole = "marketer" | "designer" | "social-media-manager";

const PATTERNS = {
  marketer: { width: 380, height: 300, start: "#F7F4E8", end: "#EAE3C4", accent: "#8A7A1F", opacity: 0.2 },
  designer: { width: 460, height: 360, start: "#FFF8E0", end: "#FFE9A6", accent: "#FFD43B", opacity: 0.6 },
  "social-media-manager": { width: 380, height: 300, start: "#FFF4EC", end: "#FFDDC7", accent: "#FF8C59", opacity: 0.28 },
} as const;

export function RoleBackdrop({ role }: { role: GetStartedRole }) {
  const id = useId();
  const { width, height, start, end, accent, opacity } = PATTERNS[role];

  const gradient = (name: string, color: string, strength: number, length: number) => (
    <linearGradient
      id={`${id}-${name}`}
      x1="0"
      x2={role === "designer" ? 1 : length}
      gradientUnits={role === "designer" ? "objectBoundingBox" : "userSpaceOnUse"}
    >
      <stop stopColor={color} stopOpacity={strength * 0.15} />
      <stop offset="0.5" stopColor={color} stopOpacity={strength} />
      <stop offset="1" stopColor={color} stopOpacity={strength * 0.2} />
    </linearGradient>
  );

  return (
    <svg aria-hidden="true" focusable="false" className="block size-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id={`${id}-base`} x1="0" y1="0" x2=".9727" y2="1.2321">
          <stop stopColor={start} />
          <stop offset="1" stopColor={end} />
        </linearGradient>
        {gradient("accent", accent, opacity, role === "social-media-manager" ? 460 : 440)}
        {gradient("light", "#fff", 0.9, role === "social-media-manager" ? 460 : 440)}
      </defs>
      <rect width={width} height={height} fill={`url(#${id}-base)`} />
      {role === "marketer" && (
        <g fill="none" className={styles.marketerPattern}>
          {[-240, -160, -80, 0, 80, 160, 240, 320].map((y, index) => (
            <path key={y} transform={`translate(-30 ${y})`} d="M0 0L203.721 120.38C213.762 126.314 226.238 126.314 236.279 120.38L440 0" stroke={`url(#${id}-${index % 2 ? "light" : "accent"})`} strokeWidth="40" />
          ))}
        </g>
      )}
      {role === "designer" && (
        <g fill="none" transform="translate(230 150) rotate(45)">
          {[100, 200, 300, 400, 500, 600, 700, 800].map((size, index) => (
            <rect
              key={size}
              x={-size / 2}
              y={-size / 2}
              width={size}
              height={size}
              rx={size * 0.16}
              strokeWidth={size * 0.08}
              stroke={`url(#${id}-${index % 2 ? "light" : "accent"})`}
              className={size === 100 ? styles.designerInnerRing : styles.designerRing}
              style={{ "--start-scale": Math.max(0, (size - 200) / size) } as CSSProperties}
            />
          ))}
        </g>
      )}
      {role === "social-media-manager" && (
        <g fill="none" className={styles.socialPattern}>
          {Array.from({ length: 13 }, (_, index) => {
            const i = index - 2;
            return <path key={i} transform={`translate(${-420 + i * 72} ${270 - i * 72})`} d="M0 0H428C445.673 0 460 14.327 460 32V460" stroke={`url(#${id}-${i % 2 ? "accent" : "light"})`} strokeWidth="36" />;
          })}
        </g>
      )}
    </svg>
  );
}
