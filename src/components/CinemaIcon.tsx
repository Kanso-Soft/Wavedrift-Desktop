import React from "react";

interface CinemaIconProps {
  className?: string;
  size?: number;
  variant?: "clapper" | "badge" | "mark" | "crest";
}

/**
 * Custom SVG icon for Wavedrift Cinema.
 * Unplated Crest silhouette (optical aperture crescent + luminous Play crystal)
 * engineered for crystal-clear readability from 16px titlebar/tray up to 256px+.
 */
export const CinemaIcon: React.FC<CinemaIconProps> = ({
  className = "w-4 h-4",
  size,
  variant = "crest",
}) => {
  if (variant === "crest" || variant === "badge" || variant === "clapper") {
    const iconSize = size ?? (variant === "badge" ? 128 : 16);
    const isMicro = iconSize <= 24;
    const arcId = isMicro ? "wd_cn_hdr_arc" : "wd_cn_hero_arc";
    const playId = isMicro ? "wd_cn_hdr_play" : "wd_cn_hero_play";

    return (
      <svg
        width={iconSize}
        height={iconSize}
        style={{ minWidth: iconSize, minHeight: iconSize }}
        viewBox="0 0 128 128"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
      >
        <defs>
          <linearGradient id={arcId} x1="12" y1="18" x2="86" y2="110" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6d5bf6" />
            <stop offset="100%" stopColor="#c084fc" />
          </linearGradient>
          <linearGradient id={playId} x1="42" y1="28" x2="114" y2="98" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#e0fbff" />
            <stop offset="45%" stopColor="#2fd8e6" />
            <stop offset="100%" stopColor="#6d5bf6" />
          </linearGradient>
        </defs>
        <path
          d={
            isMicro
              ? "M20 27 C27 16 42 15 56 19 L76 26 C64 33 54 35 42 35 C31 35 27 46 27 64 C27 82 31 93 42 93 C54 93 64 95 76 102 L56 109 C28 117 9 96 9 64 C9 48 13 36 20 27 Z"
              : "M23 29 C29 19 44 17 58 21 L82 28 C71 34 61 36 46 36 C35 36 29 46 29 64 C29 82 35 92 46 92 C61 92 71 94 82 100 L58 107 C31 115 12 95 12 64 C12 49 16 38 23 29 Z"
          }
          fill={`url(#${arcId})`}
          stroke={isMicro ? "none" : "#ffffff"}
          strokeOpacity={isMicro ? 0 : 0.2}
          strokeWidth={isMicro ? 0 : 1.5}
        />
        <path
          d={
            isMicro
              ? "M51 33 C51 27 57.5 23.5 62.5 26.5 L112 57.5 C117 60.5 117 67.5 112 70.5 L62.5 101.5 C57.5 104.5 51 101 51 95 Z"
              : "M47 35 C47 29.8 53 26.6 57.6 29.3 L107 58.5 C111.8 61.3 111.8 66.7 107 69.5 L57.6 98.7 C53 101.4 47 98.2 47 93 Z"
          }
          fill={`url(#${playId})`}
          stroke={isMicro ? "none" : "#ffffff"}
          strokeOpacity={isMicro ? 0 : 0.28}
          strokeWidth={isMicro ? 0 : 1.5}
        />
      </svg>
    );
  }

  const markSize = size ?? 16;
  return (
    <svg
      width={markSize}
      height={markSize}
      style={{ minWidth: markSize, minHeight: markSize }}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M8.5 4.5 C4.5 5.5 3 8.5 3 12 C3 15.5 4.5 18.5 8.5 19.5"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M10 6.5 L20 12 L10 17.5 Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
};
