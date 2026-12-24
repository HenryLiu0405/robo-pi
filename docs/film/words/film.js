/* The film as one function of time, about one sentence: Robo-Pi, the minimal harness for robots.
   From coding harness to robot-use harness: one block carries both names, and it turns into Robo-Pi; one tool builds a tower; the same model with another harness drops it; one harness serves many models and tasks.
   Blender frames sit underneath, words on top. Times count 24 frames as a second and every cut is on a beat of 0.625; the finished film plays 30 frames a second, so it is 0.8 times as long as these times say. Gold means Robo-Pi's harness and what it does: its words, its code, the path of the robot's motion. Everything else is white or grey. */
function Film(root, data, opt) {
	opt = opt || {};
	var short = !!opt.short;
	var E = function (p, cls, css, html) {
		var e = document.createElement(cls === "img" ? "img" : "div");
		if (cls && cls !== "img") e.className = cls;
		if (css) e.style.cssText = css;
		if (html != null) e.innerHTML = html;
		p.appendChild(e);
		return e;
	};
	var clamp = function (x, a, b) {
			a = a == null ? 0 : a;
			b = b == null ? 1 : b;
			return x < a ? a : x > b ? b : x;
		},
		lerp = function (a, b, u) {
			return a + (b - a) * u;
		};
	var out = function (x) {
			return 1 - Math.pow(1 - clamp(x), 4);
		},
		io = function (x) {
			x = clamp(x);
			return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;
		},
		S = function (x) {
			x = clamp(x);
			return x * x * (3 - 2 * x);
		};
	var pending = [],
		missing = [],
		show = function (e, v) {
			e.style.visibility = v ? "visible" : "hidden";
		};
	function pic(img) {
		var last = "";
		return function (src) {
			if (src === last) return;
			last = src;
			img.src = src;
			pending.push(
				img.decode().catch(function () {
					missing.push(src);
				}),
			);
		};
	}
	/* words arrive one after another, so the eye reads them in order; a word between stars takes the accent */
	function line(p, css, text) {
		var on = false,
			html = text
				.split(" ")
				.map(function (w, i, a) {
					if (w[0] === "*") {
						on = true;
						w = w.slice(1);
					}
					var g = on,
						m = w.match(/^(.*)\*([.,:]?)$/);
					if (m) on = false;
					return (
						'<span class="w">' +
						(m ? "<b>" + m[1] + "</b>" + m[2] : g ? "<b>" + w + "</b>" : w) +
						(i < a.length - 1 ? " " : "") +
						"</span>"
					);
				})
				.join("");
		var e = E(p, "a h", css, html),
			w = [].slice.call(e.querySelectorAll(".w"));
		return function (t, a, b, gap) {
			var o = b == null ? 1 : 1 - clamp((t - b) / 0.26);
			show(e, t >= a && o > 0);
			e.style.opacity = o;
			w.forEach(function (x, i) {
				var q = out((t - a - i * (gap || 0.08)) / 0.55);
				x.style.opacity = clamp(q * 1.4);
				x.style.transform = "translateY(" + ((1 - q) * 34).toFixed(2) + "px)";
			});
		};
	}
	/* one sentence said twice: at time c the words with a second form roll over to it and the others only make room */
	function swap(p, css, words) {
		var e = E(
				p,
				"a h",
				css,
				words
					.map(function (w, i) {
						var b = w[0] === "*",
							f = (b ? w.slice(1) : w).split("|"),
							x = f.length > 1 ? '<span class="slot"><i>' + f[0] + "</i><i>" + f[1] + "</i></span>" : f[0];
						return (
							'<span class="w">' + (b ? "<b>" + x + "</b>" : x) + (i < words.length - 1 ? " " : "") + "</span>"
						);
					})
					.join(""),
			),
			w = [].slice.call(e.querySelectorAll(".w")),
			z = null;
		return function (t, a, c, b, gap) {
			var o = 1 - clamp((t - b) / 0.26);
			show(e, t >= a && o > 0);
			e.style.opacity = o;
			w.forEach(function (x, i) {
				var q = out((t - a - i * gap) / 0.55);
				x.style.opacity = clamp(q * 1.4);
				x.style.transform = "translateY(" + ((1 - q) * 34).toFixed(2) + "px)";
			});
			z =
				z ||
				[].slice.call(e.querySelectorAll(".slot")).map(function (s) {
					return {
						s: s,
						a: s.children[0],
						b: s.children[1],
						m: s.children[0].offsetWidth,
						n: s.children[1].offsetWidth,
					};
				});
			z.forEach(function (q, i) {
				var d = t - c - i * 0.1,
					u = io(d / 0.46),
					g = out(d / 0.34),
					h = out((d - 0.26) / 0.5);
				q.s.style.width = lerp(q.m, q.n, u).toFixed(2) + "px";
				q.a.style.opacity = 1 - clamp(g * 1.25);
				q.a.style.transform = "translateY(" + (-52 * g).toFixed(2) + "px)";
				q.b.style.opacity = d < 0.26 ? 0 : clamp(h * 1.5);
				q.b.style.transform = "translateY(" + ((1 - h) * 52).toFixed(2) + "px)";
			});
		};
	}
	function soft(e, t, a, b, y) {
		var q = out((t - a) / 0.6),
			o = b == null ? 1 : 1 - clamp((t - b) / 0.26);
		show(e, t >= a && o > 0);
		e.style.opacity = q * o;
		e.style.transform = "translateY(" + ((1 - q) * (y == null ? 20 : y)).toFixed(2) + "px)";
	}
	function shade(p, h, a, top) {
		return E(
			p,
			"a",
			"left:0;right:0;" +
				(top ? "top" : "bottom") +
				":0;height:" +
				h +
				"px;background:linear-gradient(to " +
				(top ? "bottom" : "top") +
				",rgba(5,5,5," +
				a +
				"),rgba(5,5,5," +
				(a * 0.68).toFixed(2) +
				") 50%,rgba(5,5,5,0))",
		);
	}
	function take(name, last) {
		var e = E(root, "full", ""),
			i = E(e, "img", "position:absolute;inset:0;width:1920px;height:1080px"),
			set = pic(i);
		return {
			el: e,
			img: i,
			at: function (t) {
				var f = Math.max(0, Math.min(last, Math.round(t * 24)));
				set(
					"../build/" +
						(opt.tag || "draft") +
						"/" +
						(name.call ? name(f) : name) +
						"/g/frame_" +
						String(f).padStart(4, "0") +
						".png",
				);
			},
		};
	}
	/* where a point of the room lands on the picture, and how large a metre is there */
	function lens(cam, p) {
		var x = p[0] - cam[0],
			y = p[1] - cam[1],
			z = p[2] - cam[2],
			w = cam[3],
			a = -cam[4],
			b = -cam[5],
			c = -cam[6],
			tx = 2 * (b * z - c * y),
			ty = 2 * (c * x - a * z),
			tz = 2 * (a * y - b * x),
			X = x + w * tx + (b * tz - c * ty),
			Y = y + w * ty + (c * tx - a * tz),
			Z = z + w * tz + (a * ty - b * tx),
			k = (cam[7] / 36) * 1920;
		return [960 + (X / -Z) * k, 540 - (Y / -Z) * k, k / -Z];
	}
	function camAt(set, t) {
		var f = t * 24 - set.f0,
			i = Math.max(0, Math.min(set.cams.length - 1, Math.floor(f))),
			j = Math.min(set.cams.length - 1, i + 1),
			u = clamp(f - i);
		return set.cams[i].map(function (v, n) {
			return lerp(v, set.cams[j][n], u);
		});
	}
	function pin(e, q, per) {
		e.style.left = "0";
		e.style.top = "0";
		e.style.transformOrigin = "0 0";
		e.style.transform =
			"translate(" + q[0].toFixed(2) + "px," + q[1].toFixed(2) + "px) scale(" + (q[2] / per).toFixed(5) + ")";
	}
	var MID = "left:0;right:0;text-align:center;",
		LOW = "left:110px;top:764px;font-size:104px";

	/* ---------- 0: from coding harness to robot-use harness, then the name ---------- */
	var A = take(function (f) {
			return f < 264 ? "L" : "S";
		}, 419),
		as = shade(A.el, 440, 0.82),
		a1 = swap(A.el, MID + "top:846px;font-size:94px", [
			"A",
			"*coding|robot-use",
			"*harness",
			"lets AI use",
			"a",
			"computer.|robot.",
		]),
		a4 = line(A.el, MID + "top:762px;font-size:106px", "The *minimal* harness for robots.");
	function sceneS(t) {
		A.at(t);
		as.style.opacity = clamp((t - 0.4) / 0.6) * (1 - clamp((t - 10.3) / 0.5));
		a1(t, short ? 1.9 : 0.9, 5.05, 9.7, short ? 0.05 : 0.09);
		a4(t, 12.5, 16.8, 0.1);
		A.img.style.opacity = 1 - S((t - 16.86) / 0.24);
	}

	/* ---------- 16.8: the logo shrinks into the cursor that types the program ---------- */
	var D = E(root, "full", ""),
		tile = E(D, "a", "background:#f4efd9"),
		TL = 0.272,
		TX = 0.434,
		TY = -0.115 + 0.026,
		TOP = 0.765;
	tile.innerHTML =
		'<svg viewBox="4 4 112 112" style="width:100%;height:100%;display:block" fill="none" stroke="#6f6114" stroke-linecap="round" stroke-linejoin="round"><g transform="translate(60 62) scale(.82) translate(-62 -62)"><path d="M28 36H92" stroke-width="12"/><path d="M44 40C44 60 42 76 34 92M76 40L77 64L92 80" stroke-width="12"/><path d="M85.4 86.1L98.6 73.9M85.4 86.1L92.2 93.4M98.6 73.9L105.4 81.2" stroke-width="6"/><circle cx="77" cy="64" r="6.5" fill="#f4efd9" stroke-width="4.5"/></g></svg>';
	var tsvg = tile.firstChild;
	function sceneD(t) {
		var c = camAt(data.camS, Math.min(t, 17.4)),
			a = lens(c, [TX + TL / 2, TY, TOP + TL]),
			b = lens(c, [TX - TL / 2, TY, TOP]),
			k = aT.box(),
			u = io((t - 16.97) / 0.62),
			r = [a[0], a[1], b[0] - a[0], b[1] - a[1]],
			q = r.map(function (v, i) {
				return lerp(v, k[i], u);
			});
		q[1] -= Math.sin(Math.PI * u) * 60;
		tile.style.left = q[0].toFixed(2) + "px";
		tile.style.top = q[1].toFixed(2) + "px";
		tile.style.width = q[2].toFixed(2) + "px";
		tile.style.height = q[3].toFixed(2) + "px";
		tile.style.borderRadius = lerp(r[2] / 4, 0, Math.pow(u, 0.6)).toFixed(2) + "px";
		tile.style.opacity = clamp((t - 16.8) / 0.06);
		/* the solid tile shows a little of its side: its back face, drawn as a shadow of the same colour, covers that side while the picture behind goes dark */
		var e = lens(c, [TX + TL / 2, TY - 0.04, TOP + TL]),
			g = lens(c, [TX - TL / 2, TY - 0.04, TOP]),
			w = 1 - S((t - 17.03) / 0.16);
		tile.style.boxShadow =
			(((e[0] + g[0] - a[0] - b[0]) / 2) * w).toFixed(2) +
			"px " +
			(((e[1] + g[1] - a[1] - b[1]) / 2) * w).toFixed(2) +
			"px 0 " +
			(((g[0] - e[0] - r[2]) / 2) * w).toFixed(2) +
			"px currentColor";
		tile.style.color = tile.style.background =
			"color-mix(in oklab, var(--ours) " + (100 * io((t - 17.0) / 0.34)).toFixed(1) + "%, #f4efd9)";
		tsvg.style.opacity = 1 - clamp((t - 17.02) / 0.16);
	}

	/* where each take starts */
	var TB = TIMELINE.B,
		TP = TIMELINE.P,
		TQ = TIMELINE.Q,
		TE = TIMELINE.E,
		LEN = TIMELINE.end;

	/* ---------- 17.5: one tool ---------- */
	var SEG = data.seg,
		CODE = data.code;
	function ticker(p) {
		/* the one code line that is moving the arm: its letters are used up as the path is */
		var e = E(
				p,
				"code m",
				"left:114px;top:924px",
				'<span class="d"></span><span class="r"></span><i class="cur"></i>',
			),
			d = e.children[0],
			r = e.children[1],
			c = e.children[2],
			put = function (used, left, cur, a) {
				show(e, a > 0);
				e.style.opacity = a;
				d.textContent = used;
				r.textContent = left;
				c.style.display = cur ? "" : "none";
			};
		return {
			type: function (t, a) {
				var n = CODE[0].length,
					i = clamp(Math.floor(t / 0.46875), 0, n - 1),
					s = CODE[0][i],
					u = clamp((t - i * 0.46875) / 0.35);
				put("", s.slice(0, Math.floor(s.length * u)), true, a);
			},
			run: function (step, a) {
				var x = 0,
					i = 0;
				while (i < SEG[0].length - 1 && step >= x + SEG[0][i]) x += SEG[0][i++];
				var s = CODE[0][i],
					n = Math.floor(s.length * clamp((step - x) / SEG[0][i]));
				put(s.slice(0, n), s.slice(n), false, a);
			},
			off: function () {
				show(e, false);
			},
			box: function () {
				var was = p.style.display;
				p.style.display = "";
				put("", "", true, 1);
				var q = c.getBoundingClientRect(),
					o = root.getBoundingClientRect();
				p.style.display = was;
				return [q.left - o.left, q.top - o.top, q.width, q.height];
			},
		};
	}
	var B = take("B", 554),
		bs = shade(B.el, 420, 0.86),
		aT = ticker(B.el),
		b1 = line(B.el, LOW, "*One tool:* Python."),
		b2 = line(B.el, LOW, "The robot runs it."),
		b3 = line(B.el, LOW, "Every move gets a receipt."),
		br = E(B.el, "code m", "left:114px;top:924px;color:var(--ours)", "completed \u00b7 150 steps"),
		b4 = line(B.el, MID + "top:838px;font-size:104px", "The same tool, again and again."),
		b5 = line(B.el, MID + "top:838px;font-size:104px", "Built with *one tool*.");
	function sceneB(f) {
		var r = f - TB;
		B.at(r);
		bs.style.opacity =
			lerp(0.7, 1, clamp((r - 3.75) / 1.2)) * (1 - 0.5 * S((r - 15.65) / 0.6) * (1 - S((r - 18.85) / 0.5)));
		if (r < 4.35) aT.type(Math.max(0, r), 1);
		else if (r < 8.35) aT.run(Math.min(149.9, Math.max(0, (r - 4.375) * 40)), 1 - clamp((r - 8.15) / 0.16));
		else aT.off();
		if (short) {
			b1(r, 4.425, 8.75, 0.06);
			b2(r, 1e9);
		} else {
			b1(r, 0.4, 3.95, 0.1);
			b2(r, 4.375, 7.95);
		}
		b3(r, 8.35, 10.45, 0.06);
		soft(br, r, 8.5, 10.45, 0);
		b4(r, 11.25, 15.75);
		b5(r, 19.375, null, 0.11);
	}

	/* ---------- the same model with the other harness ---------- */
	var P = take("P", 269),
		pt = shade(P.el, 260, 0.8, true),
		ps = shade(P.el, 330, 0.86),
		p1 = line(P.el, MID + "top:64px;font-size:100px", "Same model. Same task."),
		p2 = line(P.el, MID + "top:916px;font-size:100px", "Only the harness changed."),
		p3 = line(P.el, MID + "top:64px;font-size:100px", "Solved, out of 237 each");
	var SIDE = [
		["Pi, 4 tools", 54, -1.78, "var(--other)"],
		["Robo-Pi, 1 tool", 67, 1.78, "var(--ours)"],
	].map(function (x, i) {
		var n = E(P.el, "a"),
			v = E(P.el, "a");
		return {
			x: x[2],
			n: n,
			v: v,
			a: E(n, "a h", "left:-400px;width:800px;top:0;text-align:center;font-size:62px;color:" + x[3], x[0]),
			b: E(
				v,
				"a h n",
				"left:-400px;width:800px;top:-196px;text-align:center;font-size:400px;letter-spacing:-.04em;color:" + x[3],
				x[1],
			),
			at: 5.625 + i * 0.625,
		};
	});
	function sceneP(f) {
		var r = f - TP,
			c = camAt(data.camP, r);
		P.at(r);
		ps.style.opacity = clamp((r - 1.9) / 0.5);
		pt.style.opacity = clamp((r - 1.5) / 0.5);
		SIDE.forEach(function (q, i) {
			var up = io((r - 5.3) / 0.75);
			pin(q.n, lens(c, [q.x, -0.06, lerp(-0.045, 2.235, up)]), 240);
			pin(q.v, lens(c, [q.x, -0.06, 1.03]), 240);
			soft(q.a, r, 2.3 + i * 0.15);
			soft(q.b, r, q.at, null, 40);
		});
		p1(r, 1.875, 5.3);
		p2(r, 3.75, null, 0.1);
		p3(r, 5.625);
	}

	/* ---------- one harness, three models, many tasks ---------- */
	var Q = take("Q", 239),
		qs = shade(Q.el, 330, 0.8);
	shade(Q.el, 300, 0.82, true);
	var q1 = line(Q.el, MID + "top:114px;font-size:108px", "*One harness.* Three models."),
		q2 = line(Q.el, MID + "top:114px;font-size:108px", "*One harness.* Many tasks.");
	var MD = [
		["GPT-6.3 Astra", 3.26],
		["Gemini 4 Argon", 3.51],
		["Qwen4-35B-A3B", 4.22],
	].map(function (x) {
		var e = E(Q.el, "a", "width:560px"),
			l = E(
				e,
				"a h",
				"left:0;top:0;font-size:52px;display:flex;align-items:center;gap:18px",
				x[0] +
					'<svg viewBox="0 0 48 48" style="width:50px;height:50px;display:block;flex:none"><circle cx="24" cy="24" r="23" fill="#80c271"/><path d="M13 25l8 8 15-17" pathLength="1" fill="none" stroke="#06210d" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
			);
		return { e: e, l: l, ok: l.querySelector("svg"), tick: l.querySelector("path"), at: x[1] };
	});
	function sceneQ(f) {
		var x = f - TQ,
			C = camAt(data.camQ, x),
			on = x < 5.2;
		Q.at(x);
		qs.style.opacity = 1 - clamp((x - 4.7) / 0.5);
		q1(x, 0.15, 4.62, 0.1);
		q2(x, 5.3, null, 0.1);
		var at = MD.map(function (q, i) {
				var w = (1 - i) * 0.15;
				return lens(C, [
					data.MX + (i - 1) * 2.72 - 1.2 * Math.cos(w),
					(i === 1 ? 0 : -0.2) - 1.2 * Math.sin(w),
					0.03,
				]);
			}),
			low = Math.max(at[0][1], at[1][1], at[2][1]) + 22,
			big =
				lens(C, [data.MX, 0, 0.03])[2] / 203; /* each name starts at its panel's left edge, all three on one line */
		MD.forEach(function (q, i) {
			q.e.style.display = on ? "" : "none";
			pin(q.e, [at[i][0], low, big], 1);
			soft(q.l, x, 0.5 + i * 0.3125, 4.62);
			var u = x - q.at,
				p = out(u / 0.4);
			q.ok.style.opacity = u > 0 ? 1 : 0;
			q.ok.style.transform =
				"scale(" + (u > 0 ? 0.4 + 0.6 * p + 0.18 * Math.sin(Math.PI * clamp(u / 0.4)) : 0).toFixed(3) + ")";
			q.tick.style.strokeDasharray = "1 2";
			q.tick.style.strokeDashoffset = 1 - S((u - 0.1) / 0.25);
		});
	}

	/* ---------- the name again ---------- */
	var Z = take("E", 149),
		z1 = line(Z.el, MID + "top:752px;font-size:106px", "The *minimal* harness for robots."),
		z2 = E(Z.el, "a", MID + "top:902px;font-size:50px;color:#d9d5ca", "github.com/HenryLiu0405/robo-pi"),
		fk = E(Z.el, "a", "inset:0;background:#000");
	function sceneZ(f) {
		var r = f - TE;
		Z.at(r);
		z1(r, 1.875, null, 0.1);
		soft(z2, r, 2.9);
		fk.style.opacity = S((r - 5.6) / 0.6);
		show(fk, r > 5.6);
	}

	/* ---------- how fast each recording plays, in the corner while it does; 1.25 times what these times say ---------- */
	var tag = E(root, "tag", ""),
		SPEED = TIMELINE.speed;
	function sceneTag(t) {
		var on = SPEED.filter(function (q) {
				return t >= q[0] - 1e-6 && t < q[1] - 1e-6;
			})[0],
			a = on
				? clamp((t - on[0]) / 0.3) * (on[1] === TP || on[1] === TQ || on[1] === TE ? 1 : clamp((on[1] - t) / 0.2))
				: 0;
		show(tag, a > 0);
		if (on) tag.textContent = "Simulation" + (on[2] ? " \u00b7 " + on[2] + "\u00d7" + (on[3] || "") + " speed" : "");
		tag.style.opacity = a;
	}

	var plan = [
		[A.el, 0, TB, sceneS],
		[B.el, TB, TP, sceneB],
		[D, 16.8, 17.62, sceneD],
		[P.el, TP, TQ, sceneP],
		[Q.el, TQ, TE, sceneQ],
		[Z.el, TE, LEN + 0.01, sceneZ],
		[tag, 0, LEN + 0.01, sceneTag],
	];
	D.style.zIndex = 4;
	tag.style.zIndex = 5;
	plan.forEach(function (p) {
		p[0].style.display = "none";
	});
	var CUT = TIMELINE.short;
	function where(t) {
		if (!short) return t;
		var i = 0;
		while (i < CUT.length - 2 && t >= CUT[i + 1][0] - 1e-6) i++;
		return CUT[i][1] + t - CUT[i][0];
	}
	return {
		len: short ? CUT[CUT.length - 1][0] : LEN,
		missing: missing,
		seek: function (x) {
			var t = opt.film ? x : where(x);
			plan.forEach(function (p) {
				var on = t >= p[1] - 1e-6 && t < p[2] - 1e-6;
				p[0].style.display = on ? "" : "none";
				if (on) p[3](t);
			});
		},
		settled: function () {
			var p = pending;
			pending = [];
			return Promise.all(p);
		},
	};
}
