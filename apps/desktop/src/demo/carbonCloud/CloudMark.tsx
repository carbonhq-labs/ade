const lobes = [
  [26, 54, 22],
  [44, 43, 25],
  [72, 36, 34],
  [103, 51, 25],
  [65, 56, 20],
];

/// Stagger the dots like Carbon’s orb, shading each lobe from the upper left.
function cloudPath() {
  let path = "";
  for (let row = 0; row < 26; row++) {
    const y = 2 + row * 3;
    for (let x = 2 + (row % 2) * 1.5; x < 132; x += 3) {
      const lobe = lobes.find(([cx, cy, r]) => Math.hypot(x - cx, y - cy) < r);
      if (!lobe && (y < 52 || y > 76 || x < 26 || x > 103)) continue;
      const [cx, cy, r] = lobe ?? [65, 55, 24];
      const light = Math.hypot(x - cx + r * 0.38, y - cy + r * 0.36) / r;
      const size = Math.max(0.4, 1.52 - light * 0.77);
      const arc = `a${size} ${size} 0 1 0`;
      path += `M${x - size} ${y}${arc} ${2 * size} 0${arc} -${2 * size} 0`;
    }
  }
  return path;
}

const silhouette = cloudPath();

export default function CloudMark({ busy }: { busy: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 132 80" className="mx-auto mb-5 w-32 text-accent-mention">
      <path d={silhouette} fill="currentColor" className={busy ? "motion-safe:animate-pulse" : ""} />
    </svg>
  );
}
