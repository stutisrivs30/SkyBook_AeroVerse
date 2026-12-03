# Cloud Shader integration

- Added `src/components/CloudShader.jsx`, a self-contained WebGL cloud background with configurable speed, cloud count, and sky/cloud colors.
- Mounted it from `src/App.jsx` on every route except `/` (homepage).
- Added shared backdrop styles in `src/index.css`.
- No new runtime dependencies were added; the existing React 18 + Vite + Tailwind 3 setup is retained.

The Aceternity registry source could not be fetched in the build environment, so this is an original, self-contained implementation of the same soft animated cloud/sky effect rather than a verbatim copy of the registry file. The component API follows the documented Cloud Shader props.

To verify locally, run `npm install` and `npm run build` from this directory.
