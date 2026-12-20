import { useId } from "react";

/** Small illuminated worlds, sharing the companion's pigment and light. */
export function ModelPortrait({ id }: { id: string }) {
  const key = useId().replace(/:/g, "");
  const paint = (name: string) => "url(#" + key + name + ")";
  const ring = id === "saturnus",
    swift = id === "mercurius",
    giant = id === "jupiter";
  const r = ring ? 30 : swift ? 33 : 39;
  return (
    <svg
      className="model-portrait"
      data-world={id}
      aria-hidden="true"
      viewBox="0 0 108 108"
      fill="none"
    >
      <defs>
        <radialGradient id={key + "body"} cx=".37" cy=".29" r=".75">
          <stop stopColor={swift ? "var(--cloud-3)" : "var(--cloud-2)"} />
          <stop offset=".54" stopColor={giant ? "var(--cloud-2)" : "var(--cloud-1)"} />
          <stop offset=".83" stopColor="var(--cloud-0)" />
          <stop offset="1" stopColor="var(--cloud-3)" />
        </radialGradient>
        <radialGradient id={key + "flare"}>
          <stop stopColor="var(--cloud-4)" />
          <stop offset=".4" stopColor="var(--cloud-5)" />
          <stop offset="1" stopColor="var(--cloud-6)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={key + "ring"} x2=".95" y2=".24">
          <stop stopColor="var(--cloud-2)" />
          <stop offset=".43" stopColor="var(--cloud-3)" />
          <stop offset=".63" stopColor="#fff5ee" />
          <stop offset="1" stopColor="var(--cloud-5)" />
        </linearGradient>
        <linearGradient id={key + "wave"} x2="1" y2=".4">
          <stop stopColor="var(--cloud-3)" />
          <stop offset=".46" stopColor="var(--cloud-5)" />
          <stop offset="1" stopColor="var(--cloud-4)" />
        </linearGradient>
        <clipPath id={key + "disc"}>
          <circle cx="54" cy="54" r={r} />
        </clipPath>
        <filter id={key + "mist"} x="-40%" y="-70%" width="180%" height="240%">
          <feGaussianBlur stdDeviation="3.3" />
        </filter>
      </defs>
      <g transform={ring ? "rotate(-30 54 54)" : giant ? "rotate(18 54 54)" : "rotate(-19 54 54)"}>
        {ring && (
          <ellipse cx="54" cy="54" rx="51" ry="15" stroke="var(--cloud-2)" strokeWidth="5" />
        )}
        <g clipPath={paint("disc")}>
          <circle cx="54" cy="54" r={r} fill={paint("body")} />
          <g filter={paint("mist")}>
            <ellipse cx="38" cy={ring ? 31 : 23} rx="24" ry="8" fill="#fff" opacity=".65" />
            {giant ? (
              <>
                <path
                  d="M5 38Q56 64 102 29M5 63Q60 89 103 51"
                  stroke={paint("wave")}
                  strokeWidth="11"
                />
                <ellipse cx="68" cy="69" rx="13" ry="6" fill="var(--cloud-4)" />
              </>
            ) : swift ? (
              <path d="M14 71Q61 63 77 17L90 27Q68 75 14 71Z" fill="#fcf5ff" opacity=".72" />
            ) : (
              <circle
                cx={ring ? 65 : 71}
                cy={ring ? 41 : 48}
                r={ring ? 23 : 34}
                fill={paint("flare")}
              />
            )}
            <path d="M14 66Q45 111 92 62" stroke="var(--cloud-3)" strokeWidth="9" opacity=".66" />
          </g>
          {giant && <path d="M10 50Q56 74 97 41" stroke="#fff5f1" strokeWidth="2" opacity=".66" />}
          {!ring && !swift && !giant && (
            <path d="M69 30Q70 46 84 47Q70 49 69 63Q67 49 54 47Q67 46 69 30" fill="#fff1d2" />
          )}
        </g>
        {swift && (
          <>
            <circle cx="91" cy="35" r="8" fill="var(--cloud-5)" />
            <circle cx="17" cy="73" r="4" fill="var(--cloud-3)" />
          </>
        )}
        {ring && (
          <path
            d="M3 54a51 15 0 0 0 102 0"
            stroke={paint("ring")}
            strokeWidth="6"
            strokeLinecap="round"
          />
        )}
      </g>
    </svg>
  );
}
