/**
 * Canonical KibitzBlock Schema v1 and pure core data contracts.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, or DOM references permitted in src/core/.
 */

/** Supported host platforms. */
export type PlatformId = "youtube" | "twitch";

/** Purpose of an individual mask region. */
export type MaskRole = "eval" | "lines" | "custom";

/**
 * Visual fill strategy stored in presets (Schema v1).
 * - "sampled": Auto outer-rim median RGB or axis-aware 1D perpendicular border stretch
 *   (h >= w stretches a 2 px vertical column horizontally; w > h stretches a 2 px horizontal row vertically).
 * - "solid": Flat solid color ("slate" | "black").
 * - "blur": Frosted backdrop blur (disallowed when role === "eval").
 */
export type MaskFillStyle = "sampled" | "solid" | "blur";

/** User-selectable solid color palette variants when style === "solid" (or fallback). */
export type SolidColorVariant = "slate" | "black";

/** Backdrop style options for Board Focus Mode surround panels. */
export type BoardFocusStyle = "solid" | "frosted";

/** Target scope lifted by the optional on-screen Eye Pill quick toggle. */
export type QuickToggleScope = "all" | "custom" | "auto";

/** Global extension activation behavior. */
export type ActivationMode = "smart_auto" | "always_on" | "manual_only";

/** Per-channel persistent activation rule ("allow" = Always, "block" = Ignore). */
export type ChannelRule = "allow" | "block";

/** 5-step chess evaluation symbols ordered from White winning (0) to Black winning (4). */
export type EvalSymbol = "+-" | "±" | "=" | "∓" | "-+";

/** Fit mode for mapping decoded stream dimensions into a layout box. */
export type FitMode = "contain" | "cover";

/**
 * Normalized rectangle strictly relative to the active Rendered Video Content Rect
 * (fitted videoWidth/videoHeight stream area, excluding letterbox/pillarbox bars).
 * All values are clamped to [0, 1] and rounded to 4 decimal places (0.0001 precision).
 */
export interface NormalizedRect {
  /** Left offset in [0, 1] from the left edge of the rendered video frame. */
  x: number;
  /** Top offset in [0, 1] from the top edge of the rendered video frame. */
  y: number;
  /** Width in (0, 1] as a fraction of the rendered video frame width. */
  w: number;
  /** Height in (0, 1] as a fraction of the rendered video frame height. */
  h: number;
}

/** Pixel-space rectangle (CSS pixels or frame buffer pixels). */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Plain 8-bit RGB triple. */
export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/**
 * Single spoiler mask region within a layout variant.
 */
export interface MaskDefinition {
  /** Compact unique identifier within the variant (e.g. "m1", "m2"). */
  id: string;
  /** Normalized coordinates relative to the rendered video content rect. */
  rect: NormalizedRect;
  /** Semantic role; "blur" style is rejected/coerced to "sampled" if role === "eval". */
  role: MaskRole;
  /** Fill mode ("sampled" = Auto, "solid" = Slate/Black, "blur" = Frosted Blur). */
  style: MaskFillStyle;
  /** Optional explicit solid shade when style === "solid"; defaults to UserSettings.defaultSolidVariant. */
  solidVariant?: SolidColorVariant;
  /** Optional opaque 6-digit hex color ("#rrggbb") applied when style === "solid". */
  customColor?: string;
  /** Optional short human-readable label (e.g. "Eval Bar", "Engine Lines"). */
  label?: string;
  /**
   * Optional per-mask verification mode for role === "eval" masks:
   * - "verified": verify bar/board structure live so camera cuts fade out automatically.
   * - "static": always render when active (always enforced for non-eval masks).
   */
  verificationMode?: "verified" | "static";
  /** Optional known adjacent chessboard side ("left" | "right") for fast ROI verification & rim sampling. */
  boardSide?: "left" | "right";
  /** Optional visibility flag; hidden masks remain saved but render nothing on the video (default false). */
  hidden?: boolean;
}

/**
 * A candidate broadcast/video layout for a channel (e.g., "Live Broadcast", "Recap", "Legacy").
 * Before rendering masks, candidate ROIs with role === "eval" are verified against live frame
 * bar/board structure unless verificationMode === "static".
 */
export interface LayoutVariant {
  /** Compact variant ID unique within the ChannelPreset (e.g. "v1", "live", "recap"). */
  id: string;
  /** Human-readable layout name (e.g. "Main Recap", "Titled Tuesday Live"). */
  name: string;
  /** One or more masks applied together when this layout variant is active. */
  masks: MaskDefinition[];
  /**
   * Expected video stream aspect ratio (e.g. 1.7778 for 16:9) used to prioritize candidate
   * matching; omitted if aspect-agnostic.
   */
  aspectRatio?: number;
  /**
   * Side of the eval bar where the 8x8 chessboard sits ("left" | "right"), assisting fast ROI
   * verification on candidate presets.
   */
  boardSide?: "left" | "right";
  /**
   * "verified" (default for bundled/auto presets): confirm bar/board edges before covering so
   * camera cuts stay clean.
   * "static": apply unconditionally (used for degraded/shielded canvas or user-forced static masks).
   */
  verificationMode?: "verified" | "static";
  /** Optional manual board focus rectangle for eval-bar-less streams. */
  manualBoardRect?: NormalizedRect;
}

/**
 * Per-channel preset record (Schema v1), stored per channel key in sync storage (user-saved)
 * or bundled in src/data/presets.json.
 */
export interface ChannelPreset {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Host platform identifier. */
  platform: PlatformId;
  /**
   * Canonical channel identifier:
   * - YouTube: normalized lowercase "@handle" from live watch-page owner link
   *   (falling back to "/channel/UC..." for handle-less channels).
   * - Twitch: normalized lowercase channel login slug.
   */
  channelId: string;
  /** Human-friendly channel display name (e.g. "GothamChess", "STLChessClub"). */
  displayName?: string;
  /** Ordered list of layout variants evaluated for this channel. */
  variants: LayoutVariant[];
  /** Optional active layout variant ID within `variants` (defaults to `variants[0].id`). */
  activeVariantId?: string;
  /** Epoch milliseconds of last user create/edit. */
  updatedAt: number;
}

/** Compact per-layout summary exposed to Popup and status callers. */
export interface LayoutSummary {
  id: string;
  name: string;
  maskCount: number;
  active: boolean;
  hasManualBoardRect: boolean;
}

/**
 * Compact payload encoded into copy/paste Preset Share Codes ("KB1:<base64url>").
 */
export interface ShareCodePayload {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Optional target platform hint. */
  platform?: PlatformId;
  /** Optional channel slug/handle hint so recipients can import with 1 click. */
  channelId?: string;
  /** Optional human-readable channel/layout label. */
  displayName?: string;
  /** Exported layout variants (1 or more) with 4-decimal normalized rects. */
  variants: LayoutVariant[];
}

/**
 * Global user preferences persisted under "settings:v1" in sync storage.
 */
export interface UserSettings {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Master extension enabled toggle. */
  enabled: boolean;
  /** Dormancy / detection policy ("smart_auto" by default). */
  activationMode: ActivationMode;
  /** Automatically detect and track vertical chess evaluation bars (default true). */
  autoDetectEnabled: boolean;
  /** Default mask fill style for newly created or auto-detected eval masks ("sampled" = Auto). */
  defaultMaskStyle: MaskFillStyle;
  /** Preferred solid shade when style is "solid" or when readback degrades ("slate" default). */
  defaultSolidVariant: SolidColorVariant;
  /** Key string for hold-to-peek (default "e", case-insensitive). */
  peekKey: string;
  /** Click-to-peek reveal duration in milliseconds (default 3000). */
  peekDurationMs: number;
  /** On multi-board streams, holding/pressing peekKey targets only the hovered board's eval bar (default true). */
  peekHoveredBoardOnly: boolean;
  /** Opt-in hover-to-peek toggle (default false). */
  hoverPeekEnabled: boolean;
  /** Hover dwell delay in milliseconds before peeking when hoverPeekEnabled is true (default 300). */
  hoverPeekDelayMs: number;
  /** Stateless 5-step [+- ± = ∓ -+] Guess-the-Eval prompt on peek (default false). */
  guessEvalEnabled: boolean;
  /** Suppresses all hover outlines, peek affordances, and overlay chrome for OBS/coaching (default false). */
  streamerMode: boolean;
  /** Hides YouTube scrubber progress bar, chapter markers, and video duration (default false). */
  hideYoutubeProgressBar: boolean;
  /** Enable Board Focus Mode surround framing around the primary chessboard (default false). */
  boardFocusEnabled: boolean;
  /** Board Focus Mode backdrop style ("solid" matte or "frosted" blur, default "solid"). */
  boardFocusStyle: BoardFocusStyle;
  /** Board Focus Mode opaque hex matte color ("#rrggbb", default "#12151c"). */
  boardFocusColor: string;
  /** Show optional on-screen Eye Pill quick toggle on the video player (default false). */
  quickToggleEnabled: boolean;
  /** Mask scope lifted by the on-screen Eye Pill ("all" | "custom" | "auto", default "all"). */
  quickToggleScope: QuickToggleScope;
  /** Persistent per-channel allowlist/blocklist keyed by "<platform>:<canonicalChannelId>". */
  channelRules: Record<string, ChannelRule>;
}

/** Alias for global extension settings persisted under "settings:v1". */
export type ExtensionSettings = UserSettings;

/** Single auto-detected eval bar ROI cached per channel in storage.local. */
export interface CachedRoiEntry {
  rect: NormalizedRect;
  boardSide: "left" | "right";
  aspectRatio?: number;
  lastVerifiedAt: number;
}

/** Per-channel auto-detected ROI cache record stored strictly in storage.local (`cache:v1:<platform>:<channelId>`). */
export interface CachedChannelRois {
  schemaVersion: 1;
  platform: PlatformId;
  channelId: string;
  rois: CachedRoiEntry[];
  lastAccessedAt: number;
}

/** Plain RGBA frame buffer passed into pure sampling and CV functions. */
export interface FrameBuffer {
  /** Raw RGBA pixel bytes (length === width * height * 4). */
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

/** Result of the startup anti-fingerprinting / pixel readback self-check. */
export type CanvasProbeStatus = "ok" | "tainted" | "randomized";

/** Output of the outer-rim background matcher (`src/core/sampling/rim-fill.ts`). */
export type RimFillResult =
  | {
      mode: "solid";
      color: RgbColor;
      variance: number;
      sampleCount: number;
      sampledSide: "left" | "right" | "top" | "bottom";
    }
  | {
      mode: "stretch-horizontal";
      /** Row-major RGBA bytes of size stripWidth * stripHeight * 4 (stripWidth === 2). */
      strip: Uint8ClampedArray;
      stripWidth: number;
      stripHeight: number;
      color: RgbColor;
      variance: number;
      sampledSide: "left" | "right";
    }
  | {
      mode: "stretch-vertical";
      /** Row-major RGBA bytes of size stripWidth * stripHeight * 4 (stripHeight === 2). */
      strip: Uint8ClampedArray;
      stripWidth: number;
      stripHeight: number;
      color: RgbColor;
      variance: number;
      sampledSide: "top" | "bottom";
    }
  | {
      mode: "fallback";
      reason: string;
    };

/** Output of Click-to-Snap edge expansion (`src/core/sampling/snap-expand.ts`). */
export interface SnapResult {
  snapped: boolean;
  rect: NormalizedRect | null;
  pixelRect: PixelRect | null;
  confidence: number;
  kind: "vertical-bar" | "horizontal-bar" | "box" | "none";
}
