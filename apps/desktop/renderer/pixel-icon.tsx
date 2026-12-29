const shapes = {
  workspace: "M1 3h5V1h6v2h5v13H1zm2 2v9h12V5zM7 3v1h4V3zM4 6h4v7H4zm6 0h4v3h-4zm0 5h4v2h-4z",
  todo: "M2 2h4V1h6v1h4v15H2zm2 2v11h10V4h-2v1H6V4zM5 9h2v1h1V9h1V8h1V7h1V6h2v2h-1v1h-1v1h-1v1H9v1H8v1H7v-1H6v-1H5z",
  notes: "M3 1h13v16H3zm2 2v12h9V3zM1 4h2v2H1zm0 4h2v2H1zm0 4h2v2H1zM7 5h6v2H7zm0 4h5v1H7zm0 3h4v1H7z",
  project: "M1 3h7v2h8v3h1v8H1zm2 2v3h11V7H6V5zm0 5v4h12v-4z",
  checklist: "M1 2h4v4H1zm6 1h10v2H7zM1 8h4v3H1zm6 0h10v2H7zM1 13h4v3H1zm6 0h10v2H7z",
  plugin: "M2 2h6v6H2zm8 0h6v6h-6zM2 10h6v6H2zm8 0h6v6h-6z",
};
export function PixelIcon({ kind }: { kind: keyof typeof shapes }) {
  return <svg className="pixel-icon" aria-hidden="true" width="22" height="22" viewBox="0 0 18 18" shapeRendering="crispEdges">
    <path fill="currentColor" fillRule="evenodd" d={shapes[kind]} />
  </svg>;
}
