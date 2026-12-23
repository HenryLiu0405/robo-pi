import mdx from "@astrojs/mdx";
import { defineConfig } from "astro/config";

export default defineConfig({
	site: "https://robo-pi.here.now",
	integrations: [mdx()],
	build: { format: "directory" },
});
