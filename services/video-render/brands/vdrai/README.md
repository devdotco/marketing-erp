VDR.ai's face and mark, from the vdr-ai site repo (src/app/globals.css, src/components/Logo.tsx):
Inter (variable, latin, SIL Open Font License 1.1), the site's next/font face.
vdrai-mark-white.png is Logo.tsx's inline SVG mark (stacked file layers, blue
front sheet) in its `invert` colours, drawn at 16x for the ink tile.
local-run.mjs copies every font and image here into the render's public dir;
remotion/theme.ts (`vdrai`) loads them.
