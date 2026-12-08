interface BrandSymbolProps {
  size?: number;
}

/** Official Alvanista retro-controller speech-bubble symbol (from alvanista-symbol.svg). */
export function BrandSymbol({ size = 20 }: BrandSymbolProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 624 577"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        fill="#CDCCCC"
        d="M91 64h442a90 90 0 0 1 90 90v258a90 90 0 0 1-90 90H385.5L311.5 576L237.5 502H91a90 90 0 0 1-90-90V154a90 90 0 0 1 90-90z"
      />
      <path
        fill="#F6F7F8"
        d="M91 1h442a90 90 0 0 1 90 90v258a90 90 0 0 1-90 90H385.5L311.5 513L237.5 439H91a90 90 0 0 1-90-90V91a90 90 0 0 1 90-90z"
      />
      <rect fill="#5E5F5F" x="129" y="131" width="62" height="188" rx="8" />
      <rect fill="#5E5F5F" x="66" y="194" width="188" height="62" rx="8" />
      <circle fill="#E74D72" cx="512" cy="172.5" r="41.8" />
      <circle fill="#E74D72" cx="408" cy="276.5" r="41.8" />
    </svg>
  );
}
