import { describe, it, expect } from 'vitest';
import { render, screen } from '@/test-utils';
import { SafeMarkdown, safeMarkdownUrlTransform, sanitizeImageUrl } from '@/components/SafeMarkdown';

describe('Security: SafeMarkdown & URL Sanitization', () => {
  it('blocks javascript:, data:, vbscript:, file:, and protocol-relative URLs', () => {
    expect(safeMarkdownUrlTransform('javascript:alert(1)', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('  JaVaScRiPt:alert(1)', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('java\tscript:alert(1)', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('data:text/html,<script>alert(1)</script>', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('vbscript:msgbox(1)', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('file:///etc/passwd', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('//evil.example/payload', 'href')).toBe('');
    expect(safeMarkdownUrlTransform('data:image/svg+xml,<svg onload=alert(1)>', 'src')).toBe('');
    expect(safeMarkdownUrlTransform('http://insecure.example/img.png', 'src')).toBe('');
  });

  it('allows safe https links, mailto links, and relative proxy-image paths', () => {
    expect(safeMarkdownUrlTransform('https://example.com/article', 'href')).toBe('https://example.com/article');
    expect(safeMarkdownUrlTransform('mailto:test@example.com', 'href')).toBe('mailto:test@example.com');
    expect(safeMarkdownUrlTransform('/api/proxy-image?url=https%3A%2F%2Fimages.unsplash.com%2Fa.jpg', 'src')).toBe(
      '/api/proxy-image?url=https%3A%2F%2Fimages.unsplash.com%2Fa.jpg'
    );
    expect(sanitizeImageUrl('https://images.unsplash.com/photo-123')).toBe('https://images.unsplash.com/photo-123');
    expect(sanitizeImageUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('strips raw HTML and blocks XSS links/images inside Markdown', () => {
    const maliciousMarkdown = [
      'Hola **atleta**',
      '',
      '<script>window.__xss=true</script>',
      '<img src=x onerror=alert(1)>',
      '',
      '[Click me](javascript:alert(1))',
      '[Safe link](https://example.com/study)',
      '![Bad img](data:text/html,xss)',
      '![Good img](/api/proxy-image?url=https%3A%2F%2Fimages.unsplash.com%2Fphoto.jpg)',
    ].join('\n');

    const { container } = render(<SafeMarkdown>{maliciousMarkdown}</SafeMarkdown>);

    expect(screen.getByText('atleta')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).not.toContain('onerror');

    // javascript: link should not render as an <a> with href
    const clickMe = screen.getByText('Click me');
    expect(clickMe.tagName).toBe('SPAN');

    // Safe external link should have rel="noopener noreferrer" and target="_blank"
    const safeLink = screen.getByRole('link', { name: 'Safe link' });
    expect(safeLink).toHaveAttribute('href', 'https://example.com/study');
    expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(safeLink).toHaveAttribute('target', '_blank');

    // Only the safe image should render
    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute(
      'src',
      '/api/proxy-image?url=https%3A%2F%2Fimages.unsplash.com%2Fphoto.jpg'
    );
  });
});
