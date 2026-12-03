/**
 * Configuration options for the OmniComment in-editor and sidebar comment boxes.
 */
export type CommentBoxWidthMode = 'compact' | 'standard' | 'wide' | 'custom';
export type CommentBoxPlacement = 'inline' | 'margin-right' | 'margin-left' | 'sidebar' | 'floating';
export type CommentBoxStylePreset =
  | 'default'
  | 'google-docs'
  | 'notion'
  | 'github'
  | 'sticky-note'
  | 'glass'
  | 'minimal'
  | 'bordered'
  | 'high-contrast';

export type CommentBoxShadowLevel = 'preset' | 'none' | 'subtle' | 'medium' | 'elevated';
export type CommentBoxPaddingLevel = 'preset' | 'compact' | 'normal' | 'spacious';

export interface CustomCommentBoxStyle {
  backgroundColor?: string;
  borderColor?: string;
  accentColor?: string;
  textColor?: string;
  borderRadius?: number;
  borderWidth?: number;
  shadow?: CommentBoxShadowLevel;
  padding?: CommentBoxPaddingLevel;
}

export interface CommentBoxConfig {
  widthMode: CommentBoxWidthMode;
  placement: CommentBoxPlacement;
  uiStyle: CommentBoxStylePreset;
  minWidth: number;
  maxWidth: number;
  fontSize: number;
  enableMarkdown: boolean;
  showAvatars: boolean;
  showThreadGuide: boolean;
  showResolved: boolean;
  voiceEnabled?: boolean;
  defaultAuthor?: string;
  customStyle?: CustomCommentBoxStyle;
}

export const DEFAULT_COMMENT_BOX_CONFIG: CommentBoxConfig = {
  widthMode: 'standard',
  placement: 'inline',
  uiStyle: 'default',
  minWidth: 320,
  maxWidth: 460,
  fontSize: 12,
  enableMarkdown: true,
  showAvatars: true,
  showThreadGuide: true,
  showResolved: true,
  voiceEnabled: true,
  defaultAuthor: '',
  customStyle: {}
};

const SHADOW_CSS_MAP: Record<Exclude<CommentBoxShadowLevel, 'preset'>, string> = {
  none: 'none',
  subtle: '0 1px 4px rgba(0, 0, 0, 0.10)',
  medium: '0 3px 12px rgba(0, 0, 0, 0.18)',
  elevated: '0 6px 22px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.14)'
};

const PADDING_CSS_MAP: Record<Exclude<CommentBoxPaddingLevel, 'preset'>, string> = {
  compact: '4px 8px',
  normal: '8px 12px',
  spacious: '12px 16px'
};

// Invariant: Sanitizes and clamps user-supplied custom comment box style overrides.
// Why: Prevents malformed CSS values or extreme dimensions from breaking webview layout.
// Example: normalizeCustomStyle({ borderRadius: 99, backgroundColor: '#fff' }) -> { borderRadius: 24, backgroundColor: '#fff' }
export function normalizeCustomStyle(raw?: Partial<CustomCommentBoxStyle>): CustomCommentBoxStyle {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const clean: CustomCommentBoxStyle = {};
  const colorKeys: ('backgroundColor' | 'borderColor' | 'accentColor' | 'textColor')[] = [
    'backgroundColor',
    'borderColor',
    'accentColor',
    'textColor'
  ];
  for (const key of colorKeys) {
    const val = raw[key];
    if (typeof val === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(val.trim())) {
      clean[key] = val.trim();
    }
  }
  if (typeof raw.borderRadius === 'number' && Number.isFinite(raw.borderRadius)) {
    clean.borderRadius = Math.max(0, Math.min(24, Math.round(raw.borderRadius)));
  }
  if (typeof raw.borderWidth === 'number' && Number.isFinite(raw.borderWidth)) {
    clean.borderWidth = Math.max(0, Math.min(6, Math.round(raw.borderWidth)));
  }
  if (raw.shadow && ['preset', 'none', 'subtle', 'medium', 'elevated'].includes(raw.shadow) && raw.shadow !== 'preset') {
    clean.shadow = raw.shadow;
  }
  if (raw.padding && ['preset', 'compact', 'normal', 'spacious'].includes(raw.padding) && raw.padding !== 'preset') {
    clean.padding = raw.padding;
  }
  return clean;
}

// Invariant: Converts CustomCommentBoxStyle into CSS custom properties only for explicitly overridden fields.
// Why: Preserves the underlying preset's defaults for any attribute the user did not override.
// Example: resolveCustomStyleCssVars({ borderRadius: 16 }) -> { '--omni-custom-radius': '16px' }
export function resolveCustomStyleCssVars(customStyle?: Partial<CustomCommentBoxStyle>): Record<string, string> {
  const clean = normalizeCustomStyle(customStyle);
  const vars: Record<string, string> = {};
  if (clean.backgroundColor) vars['--omni-custom-bg'] = clean.backgroundColor;
  if (clean.borderColor) vars['--omni-custom-border'] = clean.borderColor;
  if (clean.accentColor) vars['--omni-custom-accent'] = clean.accentColor;
  if (clean.textColor) vars['--omni-custom-text'] = clean.textColor;
  if (clean.borderRadius !== undefined) vars['--omni-custom-radius'] = `${clean.borderRadius}px`;
  if (clean.borderWidth !== undefined) vars['--omni-custom-border-width'] = `${clean.borderWidth}px`;
  if (clean.shadow && clean.shadow !== 'preset') vars['--omni-custom-shadow'] = SHADOW_CSS_MAP[clean.shadow];
  if (clean.padding && clean.padding !== 'preset') vars['--omni-custom-padding'] = PADDING_CSS_MAP[clean.padding];
  return vars;
}

// Invariant: Resolves effective pixel dimensions and font size based on width density preset.
// Why: Provides predictable, ergonomic footprints across compact, standard, wide, and custom user setups.
// Example: resolveCommentBoxDimensions({ widthMode: 'compact' }) -> { minWidth: 280, maxWidth: 360, fontSize: 11 }
export function resolveCommentBoxDimensions(config?: Partial<CommentBoxConfig>): {
  minWidth: number;
  maxWidth: number;
  fontSize: number;
} {
  const mode = config?.widthMode || 'standard';
  const customMinWidth = config?.minWidth ?? 320;
  const customMaxWidth = config?.maxWidth ?? 460;
  const customFontSize = config?.fontSize ?? 12;

  if (mode === 'compact') {
    return {
      minWidth: 280,
      maxWidth: 360,
      fontSize: config?.fontSize ?? 11
    };
  }

  if (mode === 'wide') {
    return {
      minWidth: 420,
      maxWidth: 640,
      fontSize: config?.fontSize ?? 13
    };
  }

  if (mode === 'custom') {
    return {
      minWidth: Math.max(160, customMinWidth),
      maxWidth: Math.max(customMinWidth, customMaxWidth),
      fontSize: customFontSize
    };
  }

  return {
    minWidth: 320,
    maxWidth: 460,
    fontSize: customFontSize
  };
}
