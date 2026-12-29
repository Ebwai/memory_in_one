import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];
// Record previews live inside edit buttons. Keep them non-interactive and offline.
const components: Components = {
  a: ({ children, href }) => <span className="md-link" title={href}>{children}</span>,
  img: ({ alt }) => <span>〔图片 · {alt || "无描述"}〕</span>,
  input: ({ checked }) => <span>{checked ? "☑ " : "☐ "}</span>,
};
const inline: Components = {
  ...components,
  p: ({ children }) => <span>{children}</span>,
  li: ({ children }) => <span>• {children} </span>,
  pre: ({ children }) => <span>{children}</span>,
  tr: ({ children }) => <span>{children} </span>,
  td: ({ children }) => <span>{children} </span>,
};
export function hasMarkdown(text: string) {
  return /[#*_~\x60[<>|\\]|^(?:[-+] |\d+[.)] |    |-{3,}|=+$)|https?:\/\//m.test(text);
}
export const RecordMarkdown = memo(function RecordMarkdown({ text, compact = false }: { text: string; compact?: boolean }) {
  if (!hasMarkdown(text)) return <>{text}</>;
  return <span className={compact ? "record-md md-compact" : "record-md"}>
    <Markdown remarkPlugins={plugins} components={compact ? inline : components}
      disallowedElements={compact ? ["ul","ol","table","thead","tbody","blockquote","h1","h2","h3","h4","h5","h6","hr","th"] : []}
      unwrapDisallowed>{text}</Markdown>
  </span>;
});
