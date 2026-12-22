import { defineConfig } from 'drizzle-kit';

export default defineConfig({
	schema: './src/lib/server/db/schema.ts',
	out: './drizzle',
	dialect: 'postgresql',
	dbCredentials: {
		url:
			process.env.DATABASE_URL?.trim() ||
			'postgres://lolobase:lolobase@localhost:5432/lolobase'
	},
	strict: true,
	verbose: true
});
