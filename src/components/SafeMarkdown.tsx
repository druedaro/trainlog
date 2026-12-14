import type { ComponentPropsWithoutRef, ComponentType } from 'react';
import ReactMarkdown, { type Components, type ExtraProps, type Options } from 'react-markdown';

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F-\u009F]/g;
const SAFE_LINK_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
const SAFE_IMAGE_PROTOCOLS = new Set(['https:']);

const ALLOWED_MARKDOWN_ELEMENTS: readonly string[] = [
  'p',
  'br',
  'strong',
  'em',
  'del',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'code',
  'pre',
  'hr',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'span',
];

function stripControlAndTrim(raw: string): string {
  return raw.replace(CONTROL_CHARS_REGEX, '').trim();
}

/**
 * Validates and sanitizes URLs rendered by Markdown links and images.
 * Blocks javascript:, data:, vbscript:, file:, protocol-relative (//) and arbitrary schemes.
 */
export function safeMarkdownUrlTransform(url: string, key: string): string {
  const cleaned = stripControlAndTrim(url);
  if (!cleaned) return '';

  // Reject protocol-relative URLs (e.g. //evil.com)
  if (cleaned.startsWith('//')) return '';

  // Allow relative paths (e.g. /api/proxy-image?url=...) and same-page anchors (#section)
  if (cleaned.startsWith('/') || (key !== 'src' && cleaned.startsWith('#'))) {
    return cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    const allowedProtocols = key === 'src' ? SAFE_IMAGE_PROTOCOLS : SAFE_LINK_PROTOCOLS;
    if (!allowedProtocols.has(parsed.protocol)) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Validates image URLs before passing them to <img> elements outside Markdown.
 */
export function sanitizeImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const safe = safeMarkdownUrlTransform(url, 'src');
  return safe || undefined;
}

type SafeMarkdownProps = Omit<Options, 'urlTransform' | 'skipHtml' | 'allowedElements' | 'disallowedElements'>;

export function SafeMarkdown({ components, ...props }: SafeMarkdownProps) {
  const CustomImg = components?.img;
  const CustomAnchor = components?.a;

  const safeComponents: Components = {
    ...components,
    a: ({ node, href, children, ...anchorProps }: ComponentPropsWithoutRef<'a'> & { node?: unknown }) => {
      const safeHref = href ? safeMarkdownUrlTransform(href, 'href') : '';
      if (!safeHref) {
        return <span>{children}</span>;
      }

      const isExternal = /^https?:\/\//i.test(safeHref);
      const linkProps = {
        ...anchorProps,
        href: safeHref,
        ...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
      };

      if (CustomAnchor && typeof CustomAnchor !== 'string') {
        const AnchorComponent = CustomAnchor as ComponentType<ComponentPropsWithoutRef<'a'> & ExtraProps>;
        return <AnchorComponent node={node as never} {...linkProps}>{children}</AnchorComponent>;
      }

      return (
        <a {...linkProps} className="text-primary underline underline-offset-2 hover:text-primary/80">
          {children}
        </a>
      );
    },
    img: ({ node, src, alt, ...imgProps }: ComponentPropsWithoutRef<'img'> & { node?: unknown }) => {
      const safeSrc = src ? safeMarkdownUrlTransform(src, 'src') : '';
      if (!safeSrc) {
        return null;
      }

      if (CustomImg && typeof CustomImg !== 'string') {
        const ImgComponent = CustomImg as ComponentType<ComponentPropsWithoutRef<'img'> & ExtraProps>;
        return <ImgComponent node={node as never} src={safeSrc} alt={alt ?? ''} {...imgProps} />;
      }

      return (
        <img
          src={safeSrc}
          alt={alt ?? ''}
          loading="lazy"
          className="mt-3 w-full max-w-sm aspect-video object-cover rounded-xl border border-primary/20 shadow-sm bg-muted"
          {...imgProps}
        />
      );
    },
  };

  return (
    <ReactMarkdown
      {...props}
      skipHtml
      allowedElements={ALLOWED_MARKDOWN_ELEMENTS}
      urlTransform={safeMarkdownUrlTransform}
      components={safeComponents}
    />
  );
}
