import { alvaTheme } from "../theme";

interface BrandSymbolProps {
  size?: number;
}

/** Compact Alvanista speech-bubble symbol for Decky sidebar icon and plugin header. */
export function BrandSymbol({ size = 20 }: BrandSymbolProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M16 3C8.82 3 3 8.15 3 14.5C3 17.95 4.74 21.04 7.48 23.14L6 29L12.06 25.63C13.31 25.87 14.63 26 16 26C23.18 26 29 20.85 29 14.5C29 8.15 23.18 3 16 3Z"
        fill={alvaTheme.brand}
      />
      <path
        d="M16 9L21.5 20H18.4L17.3 17.6H14.7L13.6 20H10.5L16 9ZM16 13.1L15.1 15.3H16.9L16 13.1Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}
