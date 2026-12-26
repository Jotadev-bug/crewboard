// For drizzle-kit, which is not a dependency: see README.md.
export default {
  dialect: 'postgresql',
  schema: './dist/schema.js',
  out: './migrations',
};
