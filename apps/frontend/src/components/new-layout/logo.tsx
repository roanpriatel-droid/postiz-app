'use client';

export const Logo = () => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="48"
      height="48"
      viewBox="0 0 64 64"
      fill="none"
      className="mt-[12px] text-[#0A0A0A] dark:text-white"
    >
      <rect width="64" height="64" rx="14" fill="currentColor" />
      <g strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
        <line
          x1="20"
          y1="16"
          x2="20"
          y2="48"
          className="stroke-white dark:stroke-[#0A0A0A]"
        />
        <line
          x1="20"
          y1="16"
          x2="44"
          y2="48"
          className="stroke-white dark:stroke-[#0A0A0A]"
        />
        <line
          x1="44"
          y1="16"
          x2="44"
          y2="48"
          className="stroke-[#1D4ED8] dark:stroke-[#3B82F6]"
        />
      </g>
    </svg>
  );
};
