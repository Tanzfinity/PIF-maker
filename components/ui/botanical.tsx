/**
 * In-house botanical line illustration (a lavender sprig), drawn for PIF Studio as a calm, light
 * accent in place of photography. Decorative only. Real photography would need owner-supplied,
 * licensed assets (docs/design/visual-identity.md).
 */
export function BotanicalSprig({ className = '', onDark = false }: { className?: string; onDark?: boolean }) {
  const buds = [
    [62, 30, -28],
    [70, 40, 24],
    [60, 46, -30],
    [69, 56, 26],
    [58, 62, -32],
    [66, 72, 22],
    [56, 78, -34],
  ] as const;
  return (
    <svg aria-hidden="true" viewBox="0 0 160 200" fill="none" className={className}>
      <g
        stroke={onDark ? 'var(--color-lavender)' : 'var(--color-plum-700)'}
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.55"
      >
        <path d="M64 24c4 40 0 90-14 168" />
        <path d="M58 120c-18-6-34-2-44 10 14 4 30 2 44-10z" />
        <path d="M54 150c20-8 38-4 50 8-16 4-34 2-50-8z" />
        <path d="M100 60c2 40-4 86-22 134" />
        <path d="M92 132c14-10 30-10 42 0-14 6-28 6-42 0z" />
      </g>
      <g fill="var(--color-lavender)" opacity="0.9">
        {buds.map(([x, y, r]) => (
          <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="4" ry="7.5" transform={`rotate(${r} ${x} ${y})`} />
        ))}
        {buds.slice(0, 5).map(([x, y, r]) => (
          <ellipse
            key={`b-${x}-${y}`}
            cx={x + 38}
            cy={y + 34}
            rx="3.5"
            ry="6.5"
            transform={`rotate(${-r} ${x + 38} ${y + 34})`}
          />
        ))}
      </g>
    </svg>
  );
}
