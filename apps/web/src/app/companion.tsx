"use client";
import { useId } from "react";

import { solar, cosmic, useAppearance } from "./pet-appearance";
import { SolarPet } from "./solar-pet";
export function Companion({ variant }: { variant?: string } = {}) {
  const { friend } = useAppearance();
  const body = [...solar, ...cosmic].find(([id]) => id === (variant ?? friend));
  return body ? <SolarPet name={body[0]} /> : <Cloud />;
}
function Cloud() {
  const id = useId();
  const paint = (name: string) => `url(#${id}${name})`;
  return (
    <svg aria-hidden="true" className="k-friend" viewBox="0 0 200 188">
      <defs>
        <radialGradient id={id + "body"} cx=".43" cy=".35" r=".68">
          <stop stopColor="var(--cloud-0, #33038d)" />
          <stop offset=".5" stopColor="var(--cloud-1, #6008d5)" />
          <stop offset=".8" stopColor="var(--cloud-2, #8118ff)" />
          <stop offset="1" stopColor="var(--cloud-3, #e4aaff)" />
        </radialGradient>
        <radialGradient id={id + "star"}>
          <stop stopColor="var(--cloud-4, #ffbc7e)" />
          <stop offset=".45" stopColor="var(--cloud-5, #ff59bc)" />
          <stop offset="1" stopColor="var(--cloud-6, #ed3bff)" />
        </radialGradient>
        <filter id={id + "soft"} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <path
          id={id + "shape"}
          d="M23 77C17 43 63 3 98 7C128 9 124 31 147 34C172 37 189 57 179 82C173 94 199 98 190 128C183 149 161 151 140 148C118 145 121 175 90 179C48 184 55 140 42 143C6 150 -3 110 12 94Q24 82 23 77Z"
        />
        <clipPath id={id + "clip"}>
          <use href={"#" + id + "shape"} />
        </clipPath>
      </defs>
      <g className="k-float">
        <use href={"#" + id + "shape"} fill={paint("body")} />
        <g clipPath={paint("clip")}>
          <use
            href={"#" + id + "shape"}
            fill="none"
            stroke="#edbfff"
            strokeWidth="10"
            filter={paint("soft")}
          />
          <path
            className="k-spark"
            d="M128 46L139 58L159 50L155 68L170 79L151 85L145 105L131 93L112 101L115 83L98 75L118 66L114 50Z"
            fill={paint("star")}
            filter={paint("soft")}
          />
        </g>
        <g
          stroke="#fff4d2"
          fill="none"
          strokeWidth="10"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path className="k-eye" d="M54 56Q43 69 52 84" />
          <path className="k-open" d="M82 55Q71 68 80 82" />
          <path className="k-wink" d="M85 55L70 68L85 78" />
          <path className="k-smile" d="M44 102Q64 117 89 96" />
        </g>
      </g>
    </svg>
  );
}
