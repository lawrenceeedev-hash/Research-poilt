import React, { useMemo } from "react";
import { marked } from "marked";
import katex from "katex";
import DOMPurify from "dompurify";

marked.setOptions({
  gfm: true,
  breaks: true,
});

function renderLatexAndMarkdown(raw: string): string {
  const codeBlocks: string[] = [];
  const mathHtml: string[] = [];

  // 1. Protect fenced code blocks and inline code spans first
  let text = (raw || "").replace(/```[\s\S]*?```/g, (m) => {
    const idx = codeBlocks.push(m) - 1;
    return `@@CODEBLOCK_${idx}@@`;
  });
  text = text.replace(/`[^`\n]+`/g, (m) => {
    const idx = codeBlocks.push(m) - 1;
    return `@@CODEBLOCK_${idx}@@`;
  });

  const stashMath = (expr: string, displayMode: boolean) => {
    try {
      const rendered = katex.renderToString(expr.trim(), {
        displayMode,
        throwOnError: false,
        strict: false,
      });
      const idx = mathHtml.push(rendered) - 1;
      return `@@MATH_${idx}@@`;
    } catch {
      return expr;
    }
  };

  // 2. Display math: $$...$$ and \[...\]
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) =>
    stashMath(expr, true),
  );
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) =>
    stashMath(expr, true),
  );

  // 3. Inline math: \(...\) and $...$ (avoid currency like $100)
  text = text.replace(/\\\((.+?)\\\)/g, (_, expr) => stashMath(expr, false));
  text = text.replace(
    /(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g,
    (full, expr) => {
      if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return full;
      return stashMath(expr, false);
    },
  );

  // 4. Restore code blocks before Markdown parsing
  text = text.replace(/@@CODEBLOCK_(\d+)@@/g, (_, i) => codeBlocks[Number(i)]);

  let html = marked.parse(text, { async: false }) as string;

  // 5. Restore rendered KaTeX HTML
  html = html.replace(/@@MATH_(\d+)@@/g, (_, i) => mathHtml[Number(i)]);

  // 6. Sanitize HTML while allowing KaTeX MathML/SVG and safe local /media/ or data:image/ images
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    ADD_ATTR: ["target", "rel", "class", "style", "aria-hidden"],
    ALLOWED_URI_REGEXP: /^(?:https?:|\/media\/|data:image\/)/i,
  });

  return clean;
}

export function RichMarkdown({
  content,
  onImageClick,
}: {
  content: string;
  onImageClick?: (src: string) => void;
}) {
  const html = useMemo(() => renderLatexAndMarkdown(content), [content]);

  return (
    <div
      className="rich-md"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.tagName === "IMG" && onImageClick) {
          const src = (target as HTMLImageElement).getAttribute("src");
          if (src) onImageClick(src);
        }
      }}
    />
  );
}
