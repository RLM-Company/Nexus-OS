import { useId } from "react";
export function StudioCover({ scene }: { scene: number }) {
  const id = useId();
  const palette = [
    ["#e2dac7", "#f0eee8"],
    ["#13141c", "#393550"],
    ["#fcad87", "#ffc79b"],
    ["#231753", "#7c44ff"],
    ["#091936", "#4079b2"],
    ["#0c252b", "#15585c"]
  ][scene % 6]!;
  const stars = Array.from({ length: 44 }, (_, i) => (
    <circle
      key={i}
      cx={(i * 71) % 280}
      cy={(i * i * 23) % 117}
      r={i % 4 === 0 ? 1 : 0.5}
      fill="white"
      opacity=".8"
    />
  ));
  return (
    <svg
      className="studio-cover"
      aria-hidden="true"
      viewBox="0 0 280 140"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id} x2=".28" y2="1">
          <stop stopColor={palette[0]} />
          <stop offset="1" stopColor={palette[1]} />
        </linearGradient>
        <radialGradient id={id + "s"} cx=".3" cy=".2" r=".8">
          <stop stopColor="#fff6ca" />
          <stop offset=".46" stopColor="#ffc28e" />
          <stop offset="1" stopColor="#ad538f" />
        </radialGradient>
      </defs>
      <rect width="280" height="140" fill={`url(#${id})`} />
      {scene >= 6 ? (
        <>
          <rect width="280" height="140" fill={["#272344", "#e6efb6", "#f6d2b1"][scene - 6]} />
          {scene === 6 ? (
            <g fill="none" stroke="#cfbbff">
              {Array.from({ length: 18 }, (_, i) => (
                <ellipse
                  key={i}
                  cx="223"
                  cy="72"
                  rx="41"
                  ry="76"
                  transform={`rotate(${i * 7} 223 72)`}
                />
              ))}
            </g>
          ) : scene === 7 ? (
            <g fill="#244932">
              {Array.from({ length: 10 }, (_, i) => (
                <rect
                  key={i}
                  x={143 + i * 12}
                  y={90 - 8 * i}
                  width="9"
                  height="99"
                  rx="4"
                  transform="skewX(-10)"
                />
              ))}
            </g>
          ) : (
            <>
              <circle cx="211" cy="59" r="36" fill="#ef7141" />
              <path d="M75 143l108-78 32 28 45-60 40 95v20" fill="#704737" />
              <path d="M95 143L231 87l49 35v23" fill="#352a32" />
            </>
          )}
          <g fill={scene === 6 ? "#fff" : "#212421"}>
            <text x="16" y="23" fontSize="9" letterSpacing="2">
              0{scene - 5} / STUDIO
            </text>
            <text x="16" y="80" fontSize="24" fontWeight="600" letterSpacing="-1">
              {["Проект", "Продукт", "Маршрут"][scene - 6]}
            </text>
            <path d="M16 98h72m-72 6h45" stroke="currentColor" opacity=".6" />
          </g>
        </>
      ) : scene % 6 === 0 ? (
        <>
          <text x="16" y="34" fontFamily="Georgia,serif" fontSize="24" fill="#34332e">
            Forma
          </text>
          <path d="M25 140V95L198 29l82 12v99" fill="#fdf9f1" />
          <path d="M198 29v111h82V41" fill="#8d8073" />
          <path d="M47 140v-33l130-44v77" fill="#353531" />
          {Array.from({ length: 18 }, (_, i) => (
            <path
              key={i}
              d={`M${51 + i * 7} ${106 - i * 2.35}V140`}
              stroke="#9e8e7b"
              strokeWidth="2"
            />
          ))}
          <path d="M140 140V98l108-24 32 6v60" fill="#dfd5c7" />
          <path d="M248 74v66h32V80" fill="#5b534b" />
          <path d="M0 128l88-17 64 29H0" fill="#b3a392" />
        </>
      ) : scene % 6 === 1 ? (
        <>
          <text x="19" y="72" fontSize="32" fill="#d5ff86" fontWeight="600" letterSpacing="-2">
            Wave.
          </text>
          <path d="M22 83h47m-47 5h31" stroke="#fff9" strokeWidth="2" />
          {Array.from({ length: 40 }, (_, i) => (
            <ellipse
              key={i}
              cx={144 + i * 2.8}
              cy={74 - 26 * Math.sin(i / 6)}
              rx="21"
              ry={33 + 10 * Math.sin(i / 6)}
              transform={`rotate(${i * 3 - 50} ${144 + i * 2.8} 70)`}
              stroke={i < 20 ? "#b9a2ff" : "#d5ff86"}
              fill="none"
              strokeWidth="1.25"
            />
          ))}
        </>
      ) : scene % 6 === 2 ? (
        <>
          <circle cx="210" cy="58" r="37" fill="#fff5c3" />
          <text
            x="16"
            y="40"
            fontFamily="Georgia,serif"
            fontStyle="italic"
            fontSize="29"
            fill="#522839"
          >
            Altai
          </text>
          {["#e59674", "#c16865", "#724259", "#35334a", "#212a38"].map((fill, j) => (
            <path
              key={j}
              d={
                "M0 144 " +
                Array.from(
                  { length: 71 },
                  (_, i) =>
                    i * 4 +
                    "," +
                    (73 +
                      j * 13 +
                      Math.sin(i / 10 + j * 3) * 19 +
                      Math.cos(i / 3 + j) * 4 +
                      Math.sin(i * 9) * 1.6)
                ).join(" ") +
                "V144Z"
              }
              fill={fill}
            />
          ))}
        </>
      ) : scene % 6 === 3 ? (
        <>
          {stars}
          <g transform="rotate(-16 140 70)">
            {[20, 78, 143, 194, 228].map((x, i) => (
              <ellipse
                key={x}
                cx={x}
                cy="70"
                rx={30 - 5 * i}
                ry={100 - 17 * i}
                fill="none"
                stroke={i % 2 ? "#ff8bed" : "#baaaff"}
                strokeWidth={6 - i}
              />
            ))}
            <path d="M0 68h117v5H0" fill="#ff88bf" />
            <path d="M95 47L167 70 95 93l16-23Z" fill="white" />
            <path d="M111 70h56L95 93" fill="#a5baff" />
          </g>
        </>
      ) : scene % 6 === 4 ? (
        <>
          {stars}
          <circle cx="193" cy="59" r="44" fill={`url(#${id}s)`} />
          <ellipse
            cx="193"
            cy="59"
            rx="74"
            ry="9"
            transform="rotate(-22 193 59)"
            fill="none"
            stroke="#ffddb9"
            strokeWidth="3"
          />
          <path d="M0 89l58-27 90 44 132-32v68H0" fill="#7289cd" />
          <path d="M0 111Q93 74 280 125V140H0" fill="#172539" />
          <path d="M62 100a29 29 0 0 1 58 0h-58m64 1V81h15v20" fill="#d5edff" />
          <path d="M91 72V53m-8 9h16" stroke="#ff9589" strokeWidth="2" />
          <path d="M64 96h54" stroke="#455395" strokeWidth="5" />
        </>
      ) : (
        <>
          {stars}
          <g transform="translate(134 72) scale(1 .55) rotate(45)">
            {[136, 100, 64, 28].map((n, i) => (
              <rect
                key={n}
                x={-n / 2}
                y={-n / 2}
                width={n}
                height={n}
                stroke={i === 3 ? "#ffda92" : "#84f6de"}
                strokeDasharray={n * 1.6 + " " + n * 0.4}
                strokeWidth="6"
                fill="none"
                transform={`rotate(${i * 90})`}
              />
            ))}
          </g>
          <path d="M134 27l14 22-14 17-14-17" fill="#fff3ba" />
          <path d="M134 27v39l14-17" fill="#fc916a" />
        </>
      )}
    </svg>
  );
}
