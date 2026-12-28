import { useId } from "react";

const RINGS = [
  { name: "top", y: 73.1319, angle: -26 },
  { name: "middle", y: 368.688, angle: 16 },
  { name: "bottom", y: 664.243, angle: -26 },
] as const;

export function RingBackdrop() {
  const id = useId();

  return (
    <svg
      viewBox="20 60 1340 680"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      className="pointer-events-none absolute inset-0 size-full"
    >
      <defs>
        {RINGS.map(({ name }) => (
          <linearGradient key={name} id={`${id}-${name}`} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="white" stopOpacity={0.12} />
            <stop offset={0.35} stopColor="white" stopOpacity={0.5} />
            <stop offset={0.75} stopColor="white" />
            <stop offset={1} stopColor="white" />
          </linearGradient>
        ))}
      </defs>
      {RINGS.map(({ name, y, angle }) => (
        <g key={name} data-ring={name}>
          <ellipse
            cx={690}
            cy={y}
            rx={489.778}
            ry={185.778}
            transform={`rotate(${angle} 690 ${y})`}
            fill="none"
            stroke={`url(#${id}-${name})`}
            strokeWidth={67.5556}
          />
        </g>
      ))}
    </svg>
  );
}
