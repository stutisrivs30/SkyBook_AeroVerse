SKYBOOK FRONTEND UPDATE — HOMEPAGE ONLY

This package contains the updated frontend folder only.

Changes made:
- frontend/src/pages/Home.jsx: added the airplane-window homepage layout and reused the project's existing CloudShader component.
- frontend/src/index.css: added styles scoped to the homepage airplane-window classes.

No backend files were included or changed. No API routes, authentication, booking logic, routing, or shared navigation components were changed. The existing flight search form and fare calendar logic are retained.

To install:
1. Back up your current project/frontend folder.
2. Extract this ZIP.
3. Replace your project's frontend folder with the frontend folder from this ZIP.
4. If your existing frontend/.env contains your API URL, copy that .env file into the new frontend folder (it is not included in this package).
5. In a terminal, run:
   cd frontend
   npm install
   npm run dev

The package's build could not be verified in this environment because npm dependency installation timed out and Vite was therefore unavailable. Run npm install locally before starting the app.
