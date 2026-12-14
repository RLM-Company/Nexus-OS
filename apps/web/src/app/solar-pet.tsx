import { cosmic, type solar } from "./pet-appearance";
type Body = (typeof solar)[number][0] | (typeof cosmic)[number][0];
function Belt({ front, vertical }: { front: boolean; vertical: boolean }) {
  const widths = vertical ? [91, 97] : [93, 100, 109, 115];
  return (
    <g transform={vertical ? "rotate(67 100 94)" : "rotate(-19 100 94)"} fill="none">
      {widths.map((r, j) => (
        <path
          key={r}
          d={`M${100 - r} 94a${r} ${r * 0.34} 0 0 ${front ? 0 : 1} ${2 * r} 0`}
          stroke={vertical ? "#34bfbf" : ["#efac52", "#ffca72", "#dda453", "#ffdb91"][j]}
          strokeWidth={vertical ? 2 : [4, 8, 3, 2][j]}
          opacity={vertical ? 0.82 : 1}
        />
      ))}
      <path
        d="M0 94a100 34 0 0 0 200 0"
        stroke="#fff4cc"
        strokeWidth="2"
        opacity={front && !vertical ? 1 : 0}
      />
    </g>
  );
}
export function SolarPet({ name }: { name: Body }) {
  const extra = cosmic.some(([id]) => id === name);
  const comet = name === "comet",
    shift = comet
      ? "translate(-25 23) scale(.83) translate(20 20)"
      : name === "eclipse"
        ? "translate(-12 0)"
        : undefined;
  const arcs =
    name === "pulsar"
      ? [-36, 36]
      : name === "quasar"
        ? [-22, -22]
        : name === "orbi"
          ? [-19]
          : name === "nebula"
            ? [-24]
            : name === "nova"
              ? [-28]
              : [];
  const tracks = (front: boolean) =>
    arcs.map((angle, j) => {
      const radius = name === "nova" ? 87 : name === "quasar" ? 111 - j * 16 : 101;
      const tone = name === "quasar" ? "#ffab43" : name === "pulsar" ? "#7496ff" : "var(--cloud-2)";
      const d = `M${100 - radius} 94a${radius} 31 0 0 ${front ? 0 : 1} ${radius * 2} 0`;
      return (
        <g transform={`rotate(${angle} 100 94)`} key={j} fill="none" strokeLinecap="round">
          <path stroke={tone} d={d} strokeWidth={name === "quasar" ? 10 : 6} opacity=".78" />
          <path stroke="var(--cloud-3)" d={d} strokeWidth="3" />
          <path stroke="#fff9de" d={d} strokeWidth="1.3" />
        </g>
      );
    });
  const sun = name === "sun",
    vertical = name === "uranus",
    belt = vertical || name === "saturn",
    satellite = name === "earth" || name === "pluto" || name === "mars";
  const r =
    name === "eclipse"
      ? 71
      : arcs.length && name !== "nova" && name !== "nebula"
        ? 66
        : sun
          ? 69
          : vertical
            ? 69
            : belt
              ? 67
              : satellite
                ? 74
                : 81;
  return (
    <svg
      aria-hidden="true"
      className="k-friend solar-pet"
      data-body={name}
      viewBox={belt || (arcs.length > 0 && name !== "nova") ? "-20 -19 240 226" : "0 0 200 188"}
    >
      <g className="k-float">
        <g className="body-anchor" transform={shift}>
          {extra && (
            <>
              {comet && (
                <g className="cosmic-tail" fill="var(--cloud-2)">
                  <path d="M66 23Q116 23 146 -27T246 -48Q202 -43 180 9T154 134Z" opacity=".5" />
                  <path d="M43 40Q116 29 159 -17Q179 -40 210 -41Q169 -8 167 72L130 115Z" />
                  <path d="M82 34Q139 24 179 -17Q143 44 131 82Z" fill="#adfffa" />
                  <circle cx="203" cy="3" r="6" />
                  <circle cx="190" cy="39" r="4" />
                </g>
              )}
              {name === "eclipse" && (
                <circle cx="124" cy="94" r="73" fill="#d5d9ff" stroke="#adaaea" strokeWidth="2" />
              )}
              {name === "pulsar" && (
                <g fill="#7d83ff" className="pulse-light">
                  <path d="M100 -15L109 45H91ZM100 203L91 143H109Z" />
                  {[14, 174].map((y) => (
                    <ellipse
                      key={y}
                      cx="100"
                      cy={y}
                      rx="29"
                      ry="5"
                      stroke="#aaa6ff"
                      strokeWidth="2"
                      fill="none"
                    />
                  ))}
                </g>
              )}
              {tracks(false)}
            </>
          )}
          {sun && (
            <g className="pet-corona">
              {Array.from({ length: 12 }, (_, i) => (
                <path
                  key={i}
                  transform={`rotate(${i * 30} 100 94)`}
                  d="M76 34Q87 30 93 14Q100 0 108 14Q116 30 124 34Z"
                  fill={i % 2 ? "#ffbb36" : "#ff9b22"}
                />
              ))}
            </g>
          )}
          {belt && <Belt front={false} vertical={vertical} />}
          <image
            href={"/companions/" + name + ".webp"}
            x={100 - r}
            y={94 - r}
            width={2 * r}
            height={2 * r}
            className="pet-surface"
          />
          {tracks(true)}
          {name === "orbi" && (
            <g className="pet-satellite">
              {[
                [159, 28, 12],
                [25, 88, 7],
                [156, 158, 10]
              ].map(([x, y, r]) => (
                <image
                  href="/companions/orbi.webp"
                  key={x}
                  x={x}
                  y={y}
                  width={2 * r!}
                  height={2 * r!}
                />
              ))}
            </g>
          )}
          {belt && <Belt front vertical={vertical} />}
          {satellite && (
            <g className="pet-satellite">
              <image
                href={name === "earth" ? "/companions/moon.webp" : "/companions/mercury.webp"}
                x="161"
                y="33"
                width={name === "mars" ? 13 : 21}
                height={name === "mars" ? 13 : 21}
              />
              {name === "mars" && <circle cx="27" cy="147" r="5" fill="#c99573" />}
            </g>
          )}
          <path
            className="k-spark"
            d="M149 22Q150 35 162 36Q150 37 149 50Q147 37 136 36Q147 35 149 22Z"
            fill="#fff4d2"
          />
          <g className="lunar-dots" fill="#fff5da">
            <circle cx="131" cy="32" r="4" />
            <circle cx="146" cy="24" r="5" />
            <circle cx="163" cy="16" r="6" />
          </g>
          <g className="solar-gaze">
            <g
              stroke="#fff6dc"
              fill="none"
              strokeWidth="9"
              strokeLinecap="round"
              strokeLinejoin="round"
              transform="translate(-4 -4) rotate(-7 100 94)"
            >
              <path className="lunar-lids" d="M78 83q7 9 15 0M106 83q7 9 15 0" />
              <circle className="lunar-o" cx="100" cy="111" r="6" strokeWidth="5" />
              <path className="k-eye" d="M86 72Q81 81 86 91" />
              <path className="k-open" d="M114 72Q109 81 114 91" />
              <path className="k-wink" d="M120 73L108 82L120 90" />
              <path className="k-smile" d="M82 106Q99 121 117 105" />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}
