# Procedencia de las skills

Propias del proyecto: `herdr-orchestration`, `tenant-isolation`, `orca-adapter`, `durable-commands`, `event-sync`.

Copiadas de terceros el 2026-12-26, sin modificaciones de contenido (solo se renombró la carpeta):

| Carpeta | Origen | Commit | Licencia |
|---|---|---|---|
| `fastify-best-practices` | mcollina/skills `skills/fastify` | 80b0da7 | MIT (incluida) |
| `supabase-postgres-best-practices` | supabase/agent-skills | c9be0e9 | MIT (incluida) |
| `vercel-react-best-practices` | vercel-labs/agent-skills `skills/react-best-practices` | 18e8440 | MIT según su frontmatter, **sin texto de licencia** |
| `better-auth-best-practices` | better-auth/skills `better-auth/best-practices` | 20c9e88 | **Sin licencia declarada** |
| `organization-best-practices` | better-auth/skills `better-auth/organization` | 20c9e88 | **Sin licencia declarada** |

Las de Better Auth y la de Vercel están en `.gitignore`: el repositorio es público y no incluyen texto de licencia. Son opcionales; para tenerlas en otra máquina, cópialas desde su origen en `.claude/skills/`.

Si PROJECT.md o AGENTS.md contradicen una skill de terceros, mandan ellos.
