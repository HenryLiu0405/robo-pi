// Adds .in to [data-reveal] elements the first time they come into view.
const io = new IntersectionObserver(
	(entries) => {
		for (const e of entries) {
			if (!e.isIntersecting) continue;
			e.target.classList.add("in");
			io.unobserve(e.target);
		}
	},
	{ rootMargin: "0px 0px -15% 0px" },
);

for (const el of document.querySelectorAll("[data-reveal]")) io.observe(el);
