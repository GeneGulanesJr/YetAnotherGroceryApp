/**
 * Barcode normalization per tech.mobile.md: scans must be normalized before
 * local lookup and storage. UPC-E expands to its UPC-A equivalent, and
 * UPC-A / EAN-13 (leading zero) aliases are tried on lookup so the same
 * physical product matches regardless of which symbology the scanner read.
 */

export type ScannedFormat = "ean-13" | "ean-8" | "upc-a" | "upc-e" | "qr" | "unknown";

/** Barcode formats expo-camera will be configured to scan. */
export const SCAN_BARCODE_TYPES = ["ean13", "ean8", "upc_a", "upc_e", "qr"] as const;

export function digitsOnly(raw: string): string {
  return (raw ?? "").replace(/\D/g, "");
}

/** GTIN-style check digit validation (EAN-8/UPC-A/EAN-13). */
export function isValidCheckDigit(code: string): boolean {
  if (code.length < 8) {
    return false;
  }
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += Number(code[i]) * weight;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(code[code.length - 1]);
}

export function isValidEan13(code: string): boolean {
  return code.length === 13 && isValidCheckDigit(code);
}

export function isValidEan8(code: string): boolean {
  return code.length === 8 && isValidCheckDigit(code);
}

export function isValidUpcA(code: string): boolean {
  return code.length === 12 && isValidCheckDigit(code);
}

/**
 * Expands a UPC-E code to its 12-digit UPC-A equivalent.
 * Accepts 6 digits (check recomputed), 7 (data + check), or 8
 * (number system 0 + data + check). Returns null for other lengths.
 */
export function expandUpcE(code: string): string | null {
  const digits = digitsOnly(code);
  let data: string;
  if (digits.length === 8) {
    if (digits[0] !== "0") {
      return null;
    }
    data = digits.slice(1, 7);
  } else if (digits.length === 7) {
    data = digits.slice(0, 6);
  } else if (digits.length === 6) {
    data = digits;
  } else {
    return null;
  }

  const [d1, d2, d3, d4, d5, d6] = data.split("");
  const last = Number(d6);
  // Number system digit 0 is implicit in UPC-E and restored in the UPC-A form.
  let upcA11: string;
  if (last <= 2) {
    upcA11 = `0${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  } else if (last === 3) {
    upcA11 = `0${d1}${d2}${d3}00000${d4}${d5}`;
  } else if (last === 4) {
    upcA11 = `0${d1}${d2}${d3}${d4}00000${d5}`;
  } else {
    upcA11 = `0${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  }

  // Compute the check digit of the expanded form.
  let sum = 0;
  for (let i = 0, weight = 3; i < 11; i++, weight = weight === 3 ? 1 : 3) {
    sum += Number(upcA11[i]) * weight;
  }
  const check = (10 - (sum % 10)) % 10;
  return `${upcA11}${check}`;
}

export function isProbablyBarcode(raw: string): boolean {
  const digits = digitsOnly(raw);
  return (
    isValidEan13(digits) || isValidEan8(digits) || isValidUpcA(digits) ||
    (digits.length >= 6 && digits.length <= 14)
  );
}

/** Canonical storage form. QR payloads are stored verbatim. */
export function normalizeBarcode(raw: string, format: ScannedFormat): string {
  if (format === "qr") {
    return raw.trim();
  }
  const digits = digitsOnly(raw);
  if (format === "upc-e") {
    return expandUpcE(digits) ?? digits;
  }
  return digits;
}

/** Map expo-camera's barcode type strings to our format names. */
export function formatFromCameraType(type: string): ScannedFormat {
  switch (type) {
    case "ean13":
      return "ean-13";
    case "ean8":
      return "ean-8";
    case "upc_a":
      return "upc-a";
    case "upc_e":
      return "upc-e";
    case "qr":
      return "qr";
    default:
      return "unknown";
  }
}

/**
 * All keys worth trying when resolving a scan against the local database:
 * the normalized form, its EAN-13 (zero-padded) alias, its UPC-A (stripped)
 * alias, and the UPC-E expansion.
 */
export function barcodeLookupKeys(raw: string, format: ScannedFormat): string[] {
  const normalized = normalizeBarcode(raw, format);
  const keys = new Set<string>([normalized]);

  if (format !== "qr") {
    if (normalized.length === 12) {
      keys.add(`0${normalized}`);
    } else if (normalized.length === 13 && normalized.startsWith("0")) {
      keys.add(normalized.slice(1));
    }
    if (format === "upc-e") {
      const digits = digitsOnly(raw);
      keys.add(digits);
      keys.add(digits.length === 8 ? digits.slice(1) : digits);
    }
  }

  return [...keys].filter((key) => key.length > 0);
}

export interface ScannedCode {
  data: string;
  format: ScannedFormat;
}

export interface ScanRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The geometry expo-camera reports alongside a scan, in camera-view coords. */
export interface ScanGeometry {
  bounds?: {
    origin: { x: number; y: number };
    size: { width: number; height: number };
  };
  cornerPoints?: readonly { x: number; y: number }[];
}

function scanCenter(scan: ScanGeometry): { x: number; y: number } | null {
  const { bounds, cornerPoints } = scan;
  if (bounds !== undefined) {
    return {
      x: bounds.origin.x + bounds.size.width / 2,
      y: bounds.origin.y + bounds.size.height / 2,
    };
  }
  if (cornerPoints !== undefined && cornerPoints.length > 0) {
    const xs = cornerPoints.map((p) => p.x);
    const ys = cornerPoints.map((p) => p.y);
    return {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
  }
  return null;
}

/**
 * True when the scan sits inside the guide frame, so barcodes elsewhere in the
 * preview are ignored. A scan with no geometry, or an unmeasured frame, is
 * accepted: better to scan the wrong code than to stop scanning entirely.
 */
export function isScanInArea(scan: ScanGeometry, area: ScanRect | null): boolean {
  if (area === null) {
    return true;
  }
  const center = scanCenter(scan);
  if (center === null) {
    return true;
  }
  return (
    center.x >= area.x &&
    center.x <= area.x + area.width &&
    center.y >= area.y &&
    center.y <= area.y + area.height
  );
}

/**
 * Orders the codes found in one photo: check-digit-valid EAN/UPC first (the
 * product's own code), then QR and other payloads; duplicates dropped.
 */
export function rankScannedCodes(results: readonly { type: string; data: string }[]): ScannedCode[] {
  const seen = new Set<string>();
  const codes: ScannedCode[] = [];
  for (const { type, data } of results) {
    const format = formatFromCameraType(type);
    const key = normalizeBarcode(data, format);
    if ((format === "unknown" && !isProbablyBarcode(data)) || key === "" || seen.has(key)) {
      continue;
    }
    seen.add(key);
    codes.push({ data, format });
  }
  const isGtin = (c: ScannedCode) => {
    const digits = c.format === "upc-e" ? (expandUpcE(c.data) ?? "") : digitsOnly(c.data);
    return c.format !== "qr" && [8, 12, 13].includes(digits.length) && isValidCheckDigit(digits);
  };
  return codes.sort((a, b) => Number(isGtin(b)) - Number(isGtin(a)));
}
