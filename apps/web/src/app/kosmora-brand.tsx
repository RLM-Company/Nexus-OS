import { useId, type SVGProps } from "react";

export function KosmoraBrandMark(props: SVGProps<SVGSVGElement>) {
  const id = useId();
  return (
    <svg
      viewBox="30 7 650 650"
      width="24"
      height="24"
      aria-hidden="true"
      {...props}
      style={{ stroke: "none", ...props.style }}
    >
      <defs>
        <linearGradient id={id} x2=".28" y2="1">
          <stop stopColor="var(--cloud-4, #ff8bab)" />
          <stop offset=".36" stopColor="var(--cloud-5, #f15be4)" />
          <stop offset="1" stopColor="var(--cloud-2, #7424ed)" />
        </linearGradient>
      </defs>
      <g className="orbit-triad" fill={`url(#${id})`}>
        <path
          fillRule="evenodd"
          d="M92 443 Q22 302 108 181 C-5 -110 229 9 377 301 C283 161 36 262 92 443Z M162 131 Q143 56 209 106Z
M287 89 Q439 94 506 235 C792 266 594 456 266 409 C466 381 451 133 287 89Z M523 305 Q595 325 522 361Z
M498 436 Q414 575 260 559 C77 807 20 526 231 262 C155 454 368 569 498 436Z M143 506 Q131 588 191 535Z"
        />
      </g>
    </svg>
  );
}
