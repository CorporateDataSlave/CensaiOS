export const depTools = [
  {
    type: 'function',
    function: {
      name: 'vulnerability_audit',
      description: 'Run a security audit on a project or a specific file. Checks for vulnerable dependencies and security hotspots.',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Project name or project tool reference.' },
          dependencies: { type: 'object', description: 'Optional map of package names to versions.' },
          ecosystem: { type: 'string', description: 'Dependency ecosystem (default: npm).' },
          file_path: { type: 'string', description: 'The file or package.json to audit: relative to the project\'s folder, or a full path inside a project you can use.' },
          repo_root: { type: 'string', description: 'Optional: a folder inside the project that a relative file_path starts from.' },
        },
      },
    },
  },
];
