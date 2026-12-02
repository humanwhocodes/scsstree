/**
 * @fileoverview Tests for the SCSS syntax.
 * @author Nicholas C. Zakas
 */

//-----------------------------------------------------------------------------
// Imports
//-----------------------------------------------------------------------------

import assert from "node:assert";
import fs from "node:fs/promises";
import {
	fork,
	generate as cssGenerate,
	parse as cssParse,
} from "@eslint/css-tree";
import { scss } from "../src/scss.js";

//-----------------------------------------------------------------------------
// Helpers
//-----------------------------------------------------------------------------

const fixtureFilename = "./tests/fixtures/scss.scss";

/**
 * Creates a fresh SCSS syntax.
 * @returns {any} The forked syntax.
 */
function createSyntax() {
	return fork(scss);
}

//-----------------------------------------------------------------------------
// Tests
//-----------------------------------------------------------------------------

describe("SCSS", () => {
	let parse, generate, toPlainObject, walk, lexer;

	beforeEach(() => {
		({ parse, generate, toPlainObject, walk, lexer } = createSyntax());
	});

	/**
	 * Parses source text, turning any recovered parse error into a thrown one.
	 * @param {string} code The source text to parse.
	 * @param {object} [options] Options to pass to the parser.
	 * @returns {any} The AST.
	 */
	function strictParse(code, options = {}) {
		return parse(code, {
			...options,
			onParseError(error) {
				throw error;
			},
		});
	}

	/**
	 * Asserts that source text parses and regenerates to a stable result.
	 * @param {string} code The source text to parse.
	 * @param {object} [options] Options to pass to the parser.
	 * @returns {any} The generated text.
	 */
	function roundTrip(code, options = {}) {
		const output = generate(strictParse(code, options));

		assert.strictEqual(
			generate(strictParse(output, options)),
			output,
			`Generated output did not reparse to itself: ${output}`,
		);

		return output;
	}

	/**
	 * Finds the first node of a type in the AST.
	 * @param {string} code The source text to parse.
	 * @param {string} type The node type to look for.
	 * @returns {any} The plain object form of the node.
	 */
	function findNode(code, type) {
		let found = null;

		walk(strictParse(code), {
			visit: type,
			enter(node) {
				found ??= node;
			},
		});

		assert.ok(found, `No ${type} node was found in: ${code}`);

		return toPlainObject(found);
	}

	it("should be a valid syntax extension", () => {
		strictParse("a { color: var(--foo); }");
	});

	it("should not report broken type definitions", () => {
		assert.strictEqual(lexer.validate(), null);
	});

	describe("Comments", () => {
		for (const quote of ['"', "'"]) {
			for (const newline of ["\n", "\r\n", "\r", "\f"]) {
				it(`should preserve the selector after an unmatched ${quote} in a line comment with ${JSON.stringify(newline)} (#2)`, () => {
					const comment = `// unmatched ${quote} quote`;
					const code = `${comment}${newline}.a { color: red; }`;
					const comments = [];
					const ast = strictParse(code, {
						positions: true,
						onComment(value) {
							comments.push(value);
						},
					});
					assert.ok(
						ast.children.first,
						"The rule after the comment must be preserved",
					);
					const selector =
						ast.children.first.prelude.children.first.children
							.first;

					assert.deepStrictEqual(comments, [
						` unmatched ${quote} quote`,
					]);
					assert.strictEqual(selector.type, "ClassSelector");
					assert.strictEqual(selector.name, "a");
					assert.strictEqual(
						selector.loc.start.offset,
						comment.length + newline.length,
					);
					assert.strictEqual(
						selector.loc.end.offset,
						comment.length + newline.length + 2,
					);
					assert.strictEqual(generate(ast), ".a{color:red}");
					assert.strictEqual(roundTrip(code), ".a{color:red}");
				});
			}
		}

		for (const text of ["/*", "url(", '"escaped\\', "'escaped\\"]) {
			it(`should preserve subsequent lines after ${JSON.stringify(text)} inside a line comment (#2)`, () => {
				const code = `// ${text}\n// another " comment\n.a { color: red; }\n.b { color: blue; }`;
				const ast = strictParse(code, { positions: true });

				assert.strictEqual(
					ast.children.first.loc.start.offset,
					code.indexOf(".a"),
				);
				assert.strictEqual(
					ast.children.last.loc.start.offset,
					code.indexOf(".b"),
				);
				assert.strictEqual(
					roundTrip(code),
					".a{color:red}.b{color:blue}",
				);
			});
		}

		it("should preserve subsequent lines after //* banner comments", () => {
			const code =
				"//****\n// Section\n//****\n.a { color: red; }\n.b { color: blue; }";
			const comments = [];
			const ast = strictParse(code, {
				positions: true,
				onComment(value) {
					comments.push(value);
				},
			});

			assert.deepStrictEqual(comments, ["****", " Section", "****"]);
			assert.strictEqual(
				ast.children.first.loc.start.offset,
				code.indexOf(".a"),
			);
			assert.strictEqual(
				ast.children.last.loc.start.offset,
				code.indexOf(".b"),
			);
			assert.strictEqual(roundTrip(code), ".a{color:red}.b{color:blue}");
		});

		for (const code of [
			"//* banner\n.a { color: red; }",
			"//* closed */\n.a { color: red; }",
			".a { //* note\n color: red; }",
			".a { color: red; }\n//*",
		]) {
			it(`should treat //* as a line comment in ${JSON.stringify(code)}`, () => {
				assert.strictEqual(roundTrip(code), ".a{color:red}");
			});
		}

		it("should treat // as a comment through the end of the line", () => {
			assert.strictEqual(
				roundTrip("// comment\n.a { color: red; }"),
				".a{color:red}",
			);
		});

		it("should treat // as a comment at the end of a declaration", () => {
			assert.strictEqual(
				roundTrip(".a { color: red; // why\n background: blue; }"),
				".a{color:red;background:blue}",
			);
		});

		it("should treat // as a comment at the end of the file", () => {
			assert.strictEqual(
				roundTrip(".a { color: red; }\n// trailing"),
				".a{color:red}",
			);
		});

		it("should not treat // inside a string as a comment", () => {
			assert.strictEqual(
				roundTrip('.a { content: "// not a comment"; }'),
				'.a{content:"// not a comment"}',
			);
		});

		it("should not treat // inside a url as a comment", () => {
			assert.strictEqual(
				roundTrip(".a { background: url(//cdn.example.com/a.png); }"),
				".a{background:url(//cdn.example.com/a.png)}",
			);
		});

		it("should report // comments to onComment", () => {
			const comments = [];

			parse("// hello\n.a { color: red; }", {
				positions: true,
				onComment(value) {
					comments.push(value);
				},
			});

			assert.deepStrictEqual(comments, [" hello"]);
		});
	});

	describe("Variables", () => {
		it("should parse a top-level variable declaration", () => {
			assert.deepStrictEqual(
				findNode("$primary: #333;", "ScssVariableDeclaration"),
				{
					type: "ScssVariableDeclaration",
					loc: null,
					namespace: null,
					name: "primary",
					value: {
						type: "Value",
						loc: null,
						children: [
							{
								type: "Hash",
								loc: null,
								value: "333",
							},
						],
					},
					default: false,
					global: false,
				},
			);
		});

		it("should parse the !default flag", () => {
			const node = findNode(
				"$a: 1px !default;",
				"ScssVariableDeclaration",
			);

			assert.strictEqual(node.default, true);
			assert.strictEqual(node.global, false);
		});

		it("should parse the !global flag", () => {
			const node = findNode(
				".a { $b: 1px !global; }",
				"ScssVariableDeclaration",
			);

			assert.strictEqual(node.default, false);
			assert.strictEqual(node.global, true);
		});

		it("should parse both flags together", () => {
			const node = findNode(
				"$a: 1px !default !global;",
				"ScssVariableDeclaration",
			);

			assert.strictEqual(node.default, true);
			assert.strictEqual(node.global, true);
		});

		it("should parse a namespaced variable declaration", () => {
			const node = findNode("config.$a: 1px;", "ScssVariableDeclaration");

			assert.strictEqual(node.namespace, "config");
			assert.strictEqual(node.name, "a");
		});

		it("should parse a variable reference in a value", () => {
			assert.deepStrictEqual(
				findNode(".a { color: $primary; }", "ScssVariable"),
				{
					type: "ScssVariable",
					loc: null,
					name: "primary",
					namespace: null,
				},
			);
		});

		it("should parse a namespaced variable reference", () => {
			assert.deepStrictEqual(
				findNode(".a { color: colors.$primary; }", "ScssVariable"),
				{
					type: "ScssVariable",
					loc: null,
					name: "primary",
					namespace: "colors",
				},
			);
		});

		it("should parse a variable declaration inside a block", () => {
			assert.strictEqual(
				roundTrip(".a { $b: 1px; width: $b; }"),
				".a{$b:1px;width:$b}",
			);
		});

		it("should record locations for variable declarations", () => {
			const ast = strictParse("$a: 1px;", { positions: true });
			const declaration = ast.children.first;

			assert.strictEqual(declaration.loc.start.offset, 0);
			assert.strictEqual(declaration.loc.end.offset, 7);
		});
	});

	describe("Interpolation", () => {
		it("should parse interpolation in a value", () => {
			assert.deepStrictEqual(
				findNode(".a { width: #{$w}; }", "ScssInterpolation"),
				{
					type: "ScssInterpolation",
					loc: null,
					children: [
						{
							type: "ScssVariable",
							loc: null,
							name: "w",
							namespace: null,
						},
					],
				},
			);
		});

		it("should parse interpolation in a selector", () => {
			assert.strictEqual(
				roundTrip("#{$sel} .b { color: red; }"),
				"#{$sel} .b{color:red}",
			);
		});

		it("should parse interpolation in a class selector", () => {
			assert.strictEqual(
				findNode(".icon-#{$name} { color: red; }", "ClassSelector")
					.name,
				"icon-#{$name}",
			);
		});

		it("should parse interpolation in a property name", () => {
			assert.strictEqual(
				findNode(".a { border-#{$side}-width: 1px; }", "Declaration")
					.property,
				"border-#{$side}-width",
			);
		});

		it("should treat an interpolated property as a declaration", () => {
			assert.strictEqual(
				roundTrip(".a { #{$prop}: red; }"),
				".a{#{$prop}:red}",
			);
		});

		it("should treat an interpolated selector as a rule", () => {
			assert.strictEqual(
				roundTrip(".a { #{$sel} { color: red; } }"),
				".a{#{$sel}{color:red}}",
			);
		});

		it("should parse the parent selector inside interpolation", () => {
			assert.strictEqual(
				roundTrip('.a { content: "#{&}"; b: #{&}; }'),
				'.a{content:"#{&}";b:#{&}}',
			);
		});

		it("should parse interpolation inside a function", () => {
			assert.strictEqual(
				roundTrip(".a { width: calc(100% - #{$gutter}); }"),
				".a{width:calc(100% - #{$gutter})}",
			);
		});

		it("should parse interpolation in a var() custom property name", () => {
			assert.strictEqual(
				roundTrip(
					".a { border-color: var(--#{$prefix}form-invalid-border-color); }",
				),
				".a{border-color:var(--#{$prefix}form-invalid-border-color)}",
			);
		});
	});

	describe("var()", () => {
		const names = [
			"--#{$prefix}form-invalid-border-color",
			"--#{$prefix}2-color",
			"--#{$prefix}-#{$name}",
			"--#{$prefix}2",
			"--#{$prefix}-",
			"--#{$prefix}-2-color",
			"--#{$prefix}2e3",
			"--#{$prefix}2e-3",
			"--#{$prefix}1E-2px",
			"--#{$prefix}#{$name}",
			"#{$name}",
			'-#{"-theme-color"}',
			"-#{$name}-color",
			"-#{$a}#{$b}",
			'--#{"a b"}color',
			"--#{map.get($map, name)}-2",
			"--#{$prefix}2\\.x",
			"--#{$prefix}2\\32 color",
			"--#{$prefix}2\\000032 color",
			"--#{$prefix}2\\32\r\ncolor",
			"--#{$prefix}2\\+x",
			"--#{$prefix}\\32 color",
			"--#{$prefix}\u00e9",
			"--#{$prefix}2\u{1f600}",
		];

		for (const name of names) {
			it(`should preserve the interpolated name ${name}`, () => {
				const code = `.a { color: var(${name}); }`;

				for (const parseCustomProperty of [false, true]) {
					assert.strictEqual(
						roundTrip(code, { parseCustomProperty }),
						`.a{color:var(${name})}`,
					);
				}

				const ast = strictParse(code, { positions: true });
				const value = ast.children.first.block.children.first.value;
				const fn = value.children.first;
				const identifier = fn.children.first;
				const start = code.indexOf(name);

				assert.strictEqual(value.type, "Value");
				assert.strictEqual(fn.type, "Function");
				assert.strictEqual(fn.name, "var");
				assert.strictEqual(fn.children.size, 1);
				assert.strictEqual(identifier.type, "Identifier");
				assert.strictEqual(identifier.name, name);
				assert.strictEqual(identifier.loc.start.offset, start);
				assert.strictEqual(
					identifier.loc.end.offset,
					start + name.length,
				);
				assert.strictEqual(lexer.checkStructure(ast), false);
			});
		}

		const invalid = [
			"var(--#{$prefix}+2)",
			"var(--#{$prefix}2.5px)",
			"var(--#{$prefix}2%)",
			"var(--#{$prefix}2e+3)",
			"var(--#{$prefix}1E+2px)",
			"var(--#{$prefix} color)",
			"var(--#{$prefix}/**/color)",
			"var(--#{$prefix}2/**/color)",
			"var(--#{$prefix}2\\32  color)",
			"var(--#{$prefix}2\\\ncolor)",
			"var(--#{foo)})",
			"var(--#{$prefix)",
			"var()",
			"var(2)",
			"var(-)",
			"var(-2)",
			"var(- #{$name})",
			"var(-/**/#{$name})",
			"var(-#{$name)",
			"var(--foo --bar)",
		];

		for (const value of invalid) {
			it(`should reject ${value}`, () => {
				for (const parseCustomProperty of [false, true]) {
					assert.throws(() =>
						strictParse(`.a { color: ${value}; }`, {
							parseCustomProperty,
						}),
					);
				}
			});
		}

		it("should not accept a following declaration inside malformed interpolation", () => {
			assert.throws(() =>
				strictParse("a{color:var(--#{foo); width:1px}"),
			);
		});

		const fallbacks = [
			["red", "red"],
			["var(--#{$prefix}2-color, red)", "var(--#{$prefix}2-color,red)"],
			["$fallback", "$fallback"],
			["#{$fallback}", "#{$fallback}"],
			["", ""],
			[" ", " "],
		];

		for (const [fallback, parsedFallback] of fallbacks) {
			it(`should preserve fallback ${JSON.stringify(fallback)}`, () => {
				const name = "--#{$prefix}2-color";
				const code = `.a { color: var(${name},${fallback}); }`;

				for (const parseCustomProperty of [false, true]) {
					const options = { parseCustomProperty };
					const expected = parseCustomProperty
						? parsedFallback
						: fallback;
					assert.strictEqual(
						roundTrip(code, options),
						`.a{color:var(${name},${expected})}`,
					);

					const fn = strictParse(code, options).children.first.block
						.children.first.value.children.first;
					assert.strictEqual(fn.children.size, 3);
					assert.strictEqual(
						fn.children.last.type,
						parseCustomProperty ? "Value" : "Raw",
					);
				}
			});
		}

		it("should validate interpolated names inside parsed fallbacks", () => {
			assert.throws(() =>
				strictParse(".a { color: var(--foo, var(--#{$prefix}+2)); }", {
					parseCustomProperty: true,
				}),
			);
		});

		it("should preserve ordinary CSS var() behavior", () => {
			const code =
				".a { color: VAR(/**/--foo/**/, ); width: var(--foo, var(--bar, 1px)); }";

			for (const parseCustomProperty of [false, true]) {
				const options = { parseCustomProperty };
				assert.strictEqual(
					roundTrip(code, options),
					cssGenerate(cssParse(code, options)),
				);
			}
		});
	});

	describe("Selectors", () => {
		for (const [selector, name, types] of [
			[
				".#{$prefix}-#{$name} .child",
				"#{$prefix}-#{$name}",
				["ClassSelector", "Combinator", "ClassSelector"],
			],
			[
				".#{$prefix}-#{$name}>.child",
				"#{$prefix}-#{$name}",
				["ClassSelector", "Combinator", "ClassSelector"],
			],
			[
				".#{$prefix}-#{$name}:hover",
				"#{$prefix}-#{$name}",
				["ClassSelector", "PseudoClassSelector"],
			],
			[
				".#{$prefix}-#{$name}/**/.child",
				"#{$prefix}-#{$name}",
				["ClassSelector", "ClassSelector"],
			],
			[".#{$prefix}-", "#{$prefix}-", ["ClassSelector"]],
			[
				".#{$prefix}-2x:hover",
				"#{$prefix}-2x",
				["ClassSelector", "PseudoClassSelector"],
			],
			[
				".#{$prefix}-1.b",
				"#{$prefix}-1",
				["ClassSelector", "ClassSelector"],
			],
			[
				".#{$prefix}1 > .b",
				"#{$prefix}1",
				["ClassSelector", "Combinator", "ClassSelector"],
			],
			[
				".#{$prefix}-2\u00e9:hover",
				"#{$prefix}-2\u00e9",
				["ClassSelector", "PseudoClassSelector"],
			],
			[
				String.raw`.#{$prefix}-2\78:hover`,
				String.raw`#{$prefix}-2\78`,
				["ClassSelector", "PseudoClassSelector"],
			],
			[
				String.raw`.#{$prefix}-2\000078 :hover`,
				String.raw`#{$prefix}-2\000078 `,
				["ClassSelector", "PseudoClassSelector"],
			],
			[
				".#{$prefix}1e2\u00e9.b",
				"#{$prefix}1e2\u00e9",
				["ClassSelector", "ClassSelector"],
			],
		]) {
			it(`should preserve selector boundaries around ${selector} (#3)`, () => {
				const code = `${selector} { color: red; }`;
				const ast = strictParse(code, { positions: true });
				const children =
					ast.children.first.prelude.children.first.children.toArray();

				assert.deepStrictEqual(
					children.map(node => node.type),
					types,
				);
				assert.strictEqual(children[0].name, name);
				assert.strictEqual(children[0].loc.end.offset, name.length + 1);
				roundTrip(code);
			});
		}

		for (const selector of [
			".-",
			".#{$name}!",
			".#{$name}-#{$other",
			".#{$name}-1.5",
			".#{$name}+1",
			".#{$name}1e+2",
		]) {
			it(`should reject incomplete class selector ${selector} (#3)`, () => {
				assert.throws(() => strictParse(`${selector} { color: red; }`));
			});
		}

		for (const name of [
			"#{$prefix}-#{$name}",
			"#{$prefix}-large",
			"icon-#{$name}-#{$size}",
			"#{$prefix}-1",
			"#{$fa-css-prefix}-2x",
			"#{$prefix}1",
			"#{$prefix}2x",
			"#{$prefix}-1-#{$name}",
			"col-#{$breakpoint}-12",
		]) {
			it(`should preserve interpolated class name ${name} without recovery (#3)`, () => {
				const code = `.${name} { color: red; }`;
				const node = findNode(code, "ClassSelector");

				assert.strictEqual(node.name, name);
				assert.strictEqual(roundTrip(code), `.${name}{color:red}`);
			});
		}

		it("should parse a placeholder selector", () => {
			assert.deepStrictEqual(
				findNode("%button { border: 0; }", "ScssPlaceholderSelector"),
				{
					type: "ScssPlaceholderSelector",
					loc: null,
					name: "button",
				},
			);
		});

		it("should parse a nested placeholder selector", () => {
			assert.strictEqual(
				roundTrip(".a { %b { color: red; } }"),
				".a{%b{color:red}}",
			);
		});

		it("should parse a parent selector with a suffix", () => {
			assert.strictEqual(
				roundTrip(".block { &__element { color: red; } }"),
				".block{&__element{color:red}}",
			);
		});

		it("should parse a parent selector with a modifier", () => {
			assert.strictEqual(
				roundTrip(".block { &--modifier { color: red; } }"),
				".block{&--modifier{color:red}}",
			);
		});

		it("should parse a parent selector with a pseudo-class", () => {
			assert.strictEqual(
				roundTrip(".a { &:hover { color: red; } }"),
				".a{&:hover{color:red}}",
			);
		});

		it("should still parse a declaration that looks like a selector", () => {
			assert.strictEqual(
				roundTrip(".a { color: red; }"),
				".a{color:red}",
			);
		});
	});

	describe("Nested properties", () => {
		it("should parse a nested property block", () => {
			assert.deepStrictEqual(
				findNode(
					".a { font: { family: serif; } }",
					"ScssNestedProperty",
				),
				{
					type: "ScssNestedProperty",
					loc: null,
					property: "font",
					value: null,
					block: {
						type: "Block",
						loc: null,
						children: [
							{
								type: "Declaration",
								loc: null,
								important: false,
								property: "family",
								value: {
									type: "Value",
									loc: null,
									children: [
										{
											type: "Identifier",
											loc: null,
											name: "serif",
										},
									],
								},
							},
						],
					},
				},
			);
		});

		it("should parse a nested property block with a value", () => {
			const node = findNode(
				".a { font: 12px/1.5 { family: serif; } }",
				"ScssNestedProperty",
			);

			assert.strictEqual(node.property, "font");
			assert.strictEqual(node.value.type, "Value");
			assert.strictEqual(node.block.children.length, 1);
		});

		it("should not treat a custom property block as nested properties", () => {
			assert.strictEqual(
				findNode(":root { --a: { b: c }; }", "Declaration").property,
				"--a",
			);
		});
	});

	describe("Expressions", () => {
		const expressions = [
			[".a { width: 1px + 2px; }", ".a{width:1px + 2px}"],
			[".a { width: $a - 1px; }", ".a{width:$a - 1px}"],
			[".a { width: $a * 2; }", ".a{width:$a*2}"],
			[".a { width: $a % 2; }", ".a{width:$a%2}"],
			[".a { width: (1px + 2px) * 3; }", ".a{width:(1px + 2px)*3}"],
			[".a { width: math.div(1, 2); }", ".a{width:math.div(1,2)}"],
			['.a { width: map.get($m, "k"); }', '.a{width:map.get($m,"k")}'],
			["$m: (a: 1, b: 2);", "$m:(a:1,b:2)"],
			["$l: [1, 2, 3];", "$l:[1,2,3]"],
		];

		for (const [code, expected] of expressions) {
			it(`should parse ${code}`, () => {
				assert.strictEqual(roundTrip(code), expected);
			});
		}

		it("should fold the namespace into the function name", () => {
			assert.strictEqual(
				findNode(".a { b: math.div(1, 2); }", "Function").name,
				"math.div",
			);
		});
	});

	describe("At-rules", () => {
		for (const query of [
			"media (min-width: 10px)",
			"supports (display: grid)",
			"container (min-width: 10px)",
		]) {
			it(`should preserve top-level rule blocks for @${query} (#4)`, () => {
				const code = `@${query} { .child { color: red; } }`;
				const ast = strictParse(code);

				assert.strictEqual(
					ast.children.first.block.children.first.type,
					"Rule",
				);
				roundTrip(code);
			});

			it(`should preserve mixed and recursively nested blocks for @${query} inside a mixin (#4)`, () => {
				const code = `@mixin m { @${query} { $color: red; color: $color; &:hover { color: blue; } @supports (display: flex) { .child { color: red; } } } }`;
				const ast = strictParse(code);
				const block = ast.children.first.block.children.first.block;

				assert.deepStrictEqual(
					block.children.toArray().map(node => node.type),
					[
						"ScssVariableDeclaration",
						"Declaration",
						"Rule",
						"Atrule",
					],
				);
				assert.strictEqual(
					block.children.last.block.children.first.type,
					"Rule",
				);
				roundTrip(code);
			});
		}

		for (const query of [
			"media (min-width: 10px)",
			"supports (display: grid)",
			"container (min-width: 10px)",
		]) {
			it(`should preserve declarations and nested rules inside @${query} (#4)`, () => {
				const code = `.parent { @${query} { color: blue; .child { color: red; } } }`;
				const ast = strictParse(code);
				const block = ast.children.first.block.children.first.block;

				assert.deepStrictEqual(
					block.children.toArray().map(node => node.type),
					["Declaration", "Rule"],
				);
				assert.strictEqual(
					block.children.last.prelude.children.first.children.first
						.name,
					"child",
				);
				roundTrip(code);
			});
		}

		const atrules = [
			['@use "sass:math";', '@use "sass:math";'],
			['@use "x" as y;', '@use "x"as y;'],
			['@use "x" as *;', '@use "x"as*;'],
			['@use "x" with ($a: 1);', '@use "x"with ($a:1);'],
			['@forward "x" show $a, b;', '@forward "x"show$a,b;'],
			['@forward "x" hide $a;', '@forward "x"hide$a;'],
			['@forward "x" as y-*;', '@forward "x"as y-*;'],
			['@import "a", "b";', '@import "a","b";'],
			['@import "a";', '@import "a";'],
			[
				"@mixin m($a, $b: 1px) { color: $a; }",
				"@mixin m($a,$b:1px){color:$a}",
			],
			[
				"@mixin m($args...) { color: red; }",
				"@mixin m($args...){color:red}",
			],
			[".a { @include m; }", ".a{@include m;}"],
			[".a { @include m(1px); }", ".a{@include m(1px);}"],
			[".a { @include m { color: red; } }", ".a{@include m{color:red}}"],
			[
				".a { @include m using ($x) { color: $x; } }",
				".a{@include m using ($x){color:$x}}",
			],
			["@mixin m { @content; }", "@mixin m{@content;}"],
			["@mixin m { @content(1px); }", "@mixin m{@content (1px);}"],
			["@function f($a) { @return $a; }", "@function f($a){@return$a;}"],
			[".a { @debug $x; }", ".a{@debug$x;}"],
			['.a { @warn "x"; }', '.a{@warn "x";}'],
			['.a { @error "x"; }', '.a{@error "x";}'],
			[".a { @extend .b; }", ".a{@extend.b;}"],
			[".a { @extend %b !optional; }", ".a{@extend%b!optional;}"],
			["@at-root .b { color: red; }", "@at-root.b{color:red}"],
			[
				".a { @at-root (without: media) { color: red; } }",
				".a{@at-root (without:media){color:red}}",
			],
		];

		for (const [code, expected] of atrules) {
			it(`should parse ${code}`, () => {
				assert.strictEqual(roundTrip(code), expected);
			});
		}

		it("should allow nested rules inside a mixin", () => {
			const ast = strictParse(
				"@mixin m { color: red; .b { color: blue; } }",
			);
			const types = [];

			walk(ast, {
				enter(node) {
					types.push(node.type);
				},
			});

			assert.ok(types.includes("Rule"), "Expected a nested Rule node");
		});

		it("should allow an at-rule to end a block without a semicolon", () => {
			assert.strictEqual(
				roundTrip(".a { @include m($b...) }"),
				".a{@include m($b...);}",
			);
		});

		it("should parse an @extend prelude as a selector list", () => {
			const atrule = findNode(".a { @extend .b, .c; }", "Atrule");
			const selectorList = atrule.prelude.children[0];

			assert.strictEqual(selectorList.type, "SelectorList");
			assert.strictEqual(selectorList.children.length, 2);
		});
	});

	describe("Flow control", () => {
		const flows = [
			[".a { @if $x == 1 { color: red; } }", ".a{@if$x==1{color:red}}"],
			[
				".a { @if $x != 1 { color: red; } @else { color: blue; } }",
				".a{@if$x!=1{color:red}@else{color:blue}}",
			],
			[
				".a { @if $x > 1 { color: red; } @else if $x <= 2 { color: blue; } }",
				".a{@if$x>1{color:red}@else if$x<=2{color:blue}}",
			],
			[
				".a { @if not $x and $y or $z { color: red; } }",
				".a{@if not$x and$y or$z{color:red}}",
			],
			[
				"@each $k, $v in $map { .a { b: $v; } }",
				"@each$k,$v in$map{.a{b:$v}}",
			],
			[
				"@for $i from 1 through 3 { .a { b: $i; } }",
				"@for$i from 1 through 3{.a{b:$i}}",
			],
			[
				"@for $i from 1 to 3 { .a { b: $i; } }",
				"@for$i from 1 to 3{.a{b:$i}}",
			],
			["@while $i > 0 { .a { b: $i; } }", "@while$i>0{.a{b:$i}}"],
		];

		for (const [code, expected] of flows) {
			it(`should parse ${code}`, () => {
				assert.strictEqual(roundTrip(code), expected);
			});
		}
	});

	describe("Media queries", () => {
		for (const query of [
			"@supports (not (display: grid))",
			"@supports (display: grid) and (not (display: inline-grid))",
			"@supports ((display: grid) and (not (display: flex)))",
			"@supports (selector(.a > .b) or (display: grid))",
			"@media ((min-width: 10px) or (max-width: 5px))",
		]) {
			it(`should preserve nested condition structure in ${query} (#5)`, () => {
				const code = `${query} { .a { color: red; } }`;
				const ast = strictParse(code);
				const types = [];

				walk(ast, node => types.push(node.type));
				assert.ok(
					types.filter(type => type === "Condition").length >= 2,
				);
				assert.ok(!types.includes("Raw"));
				assert.strictEqual(lexer.checkStructure(ast), false);
				roundTrip(code);
			});
		}

		for (const [query, expected] of [
			["@container theme style(--theme: $theme)", ["style"]],
			[
				"@container style(--theme: dark) and scroll-state(stuck: top)",
				["style", "scroll-state"],
			],
			[
				"@container (style(--theme: dark) or scroll-state(stuck: top))",
				["style", "scroll-state"],
			],
			["@container unknown-feature(foo: bar)", ["unknown-feature"]],
		]) {
			it(`should preserve container general-enclosed functions in ${query} (#6)`, () => {
				const code = `${query} { .a { color: red; } }`;
				const ast = strictParse(code);
				const functions = [];

				walk(ast, {
					visit: "GeneralEnclosed",
					enter(node) {
						functions.push(node.function);
					},
				});
				assert.deepStrictEqual(functions, expected);
				assert.strictEqual(lexer.checkStructure(ast), false);
				roundTrip(code);
			});
		}

		for (const query of [
			"@media (calc(1px + 2px) < width)",
			"@media (min(100px, 10vw) <= width)",
			"@media (env(safe-area-inset-top) > 10px)",
			"@media (map-get($bp, md) <= width)",
			"@media (calc(1px) < width < calc(2px))",
			"@container (calc(100px) < width)",
			"@container card (min(100px, 10vw) <= width)",
		]) {
			it(`should parse a range starting with a function in ${query}`, () => {
				const code = `${query} { .a { color: red; } }`;
				const ast = strictParse(code);
				const ranges = [];

				walk(ast, {
					visit: "FeatureRange",
					enter(node) {
						ranges.push(node);
					},
				});
				assert.strictEqual(ranges.length, 1);
				assert.strictEqual(ranges[0].left.type, "Function");
				assert.strictEqual(lexer.checkStructure(ast), false);
				roundTrip(code);
			});
		}

		for (const [query, expected] of [
			[
				"@media (calc(16) / 9 < aspect-ratio)",
				{
					kind: "media",
					left: ["Ratio", "Function", "Number"],
					leftComparison: "<",
					middle: ["Identifier"],
				},
			],
			[
				"@media (calc(16) / calc(9) <= aspect-ratio)",
				{
					kind: "media",
					left: ["Ratio", "Function", "Function"],
					leftComparison: "<=",
					middle: ["Identifier"],
				},
			],
			[
				"@media (calc(16) / 9 = aspect-ratio)",
				{
					kind: "media",
					left: ["Ratio", "Function", "Number"],
					leftComparison: "=",
					middle: ["Identifier"],
				},
			],
			[
				"@container (calc(16) / 9 < aspect-ratio)",
				{
					kind: "container",
					left: ["Ratio", "Function", "Number"],
					leftComparison: "<",
					middle: ["Identifier"],
				},
			],
			[
				"@container card (calc(16) /* gap */ / calc(9) <= aspect-ratio)",
				{
					kind: "container",
					left: ["Ratio", "Function", "Function"],
					leftComparison: "<=",
					middle: ["Identifier"],
				},
			],
			[
				"@media (aspect-ratio > calc(16) / 9)",
				{
					kind: "media",
					left: ["Identifier"],
					leftComparison: ">",
					middle: ["Ratio", "Function", "Number"],
				},
			],
			[
				"@container (1 / 2 < aspect-ratio < calc(16) / 9)",
				{
					kind: "container",
					left: ["Ratio", "Number", "Number"],
					leftComparison: "<",
					middle: ["Identifier"],
					right: ["Ratio", "Function", "Number"],
				},
			],
		]) {
			it(`should parse function-led ratio ranges in ${query}`, () => {
				const code = `${query} { .a { color: red; } }`;
				const ast = strictParse(code);
				const ranges = [];

				walk(ast, {
					visit: "FeatureRange",
					enter(node) {
						ranges.push(node);
					},
				});
				const describeTerm = node =>
					node.type === "Ratio"
						? [node.type, node.left.type, node.right?.type]
						: [node.type];

				assert.strictEqual(ranges.length, 1);
				assert.strictEqual(ranges[0].kind, expected.kind);
				assert.strictEqual(
					ranges[0].leftComparison,
					expected.leftComparison,
				);
				assert.deepStrictEqual(
					describeTerm(ranges[0].left),
					expected.left,
				);
				assert.deepStrictEqual(
					describeTerm(ranges[0].middle),
					expected.middle,
				);

				if (expected.right) {
					assert.deepStrictEqual(
						describeTerm(ranges[0].right),
						expected.right,
					);
				}

				assert.strictEqual(lexer.checkStructure(ast), false);
				roundTrip(code);
			});
		}

		it("should keep the valid terms of a condition with a malformed group", () => {
			const errors = [];
			const ast = parse(
				"@supports (display: grid) and (foo(bar): baz) { .a { color: red; } }",
				{
					onParseError(error) {
						errors.push(error);
					},
				},
			);
			const condition = ast.children.first.prelude.children.first;

			assert.ok(errors.length > 0);
			assert.deepStrictEqual(
				condition.children.toArray().map(node => node.type),
				["SupportsDeclaration", "Identifier", "GeneralEnclosed"],
			);
		});

		it("should preserve registered supports feature functions (#6)", () => {
			const node = findNode(
				"@supports selector(.a > .b) { .a { color: red; } }",
				"FeatureFunction",
			);

			assert.strictEqual(node.kind, "supports");
			assert.strictEqual(node.feature, "selector");
			assert.strictEqual(node.value.type, "Selector");
		});

		for (const query of [
			"@supports ((display grid))",
			"@container style(--theme: dark])",
			"@container style(--theme: {a: b]})",
			"@container style(--theme: {a: b)",
		]) {
			it(`should still report malformed conditions in ${query} (#5/#6)`, () => {
				assert.throws(() =>
					strictParse(`${query} { .a { color: red; } }`),
				);
			});
		}

		it("should parse grouped supports conditions without recovery (#5)", () => {
			const code =
				"@supports ((display: grid) or (display: flex)) { .a { color: red; } }";
			const ast = strictParse(code);
			const condition = ast.children.first.prelude.children.first;
			const group = condition.children.first;

			assert.strictEqual(group.type, "Condition");
			assert.deepStrictEqual(
				group.children.toArray().map(node => node.type),
				["SupportsDeclaration", "Identifier", "SupportsDeclaration"],
			);
			assert.strictEqual(group.children.toArray()[1].name, "or");
			assert.strictEqual(
				roundTrip(code),
				"@supports ((display:grid) or (display:flex)){.a{color:red}}",
			);
		});

		for (const fn of ["style(--theme: dark)", "scroll-state(stuck: top)"]) {
			it(`should parse container ${fn} as general enclosed without recovery (#6)`, () => {
				const code = `@container ${fn} { .a { color: red; } }`;
				const ast = strictParse(code);
				const term =
					ast.children.first.prelude.children.first.children.first;

				assert.strictEqual(term.type, "GeneralEnclosed");
				assert.strictEqual(term.kind, "container");
				assert.strictEqual(term.function, fn.slice(0, fn.indexOf("(")));
				roundTrip(code);
			});
		}

		for (const value of ["{a: b}", "{a: [b]; c: {d: e}}"]) {
			it(`should preserve the balanced style query value ${value}`, () => {
				const code = `@container style(--theme: ${value}) { .x {} }`;
				const ast = strictParse(code);
				const term =
					ast.children.first.prelude.children.first.children.first;

				assert.strictEqual(term.type, "GeneralEnclosed");
				assert.strictEqual(term.function, "style");
				assert.strictEqual(term.children.first.name, "--theme");
				assert.strictEqual(term.children.last.value, value);
				assert.strictEqual(lexer.checkStructure(ast), false);
				assert.strictEqual(
					roundTrip(code),
					`@container style(--theme:${value}){.x{}}`,
				);
			});
		}

		const queries = [
			[
				"@media (min-width: $w) { .a { b: c; } }",
				"@media (min-width:$w){.a{b:c}}",
			],
			[
				"@media (min-width: map.get($m, small)) { .a { b: c; } }",
				"@media (min-width:map.get($m,small)){.a{b:c}}",
			],
			["@media #{$q} { .a { b: c; } }", "@media#{$q}{.a{b:c}}"],
			[
				"@media screen and (min-width: $w) { .a { b: c; } }",
				"@media screen and (min-width:$w){.a{b:c}}",
			],
			[
				"@supports (display: $d) { .a { b: c; } }",
				"@supports (display:$d){.a{b:c}}",
			],
		];

		for (const [code, expected] of queries) {
			it(`should parse ${code}`, () => {
				assert.strictEqual(roundTrip(code), expected);
			});
		}
	});

	describe("Lexer", () => {
		/**
		 * Matches the first declaration in the source text.
		 * @param {string} code The source text to parse.
		 * @returns {any} The match result.
		 */
		function matchFirstDeclaration(code) {
			let result = null;

			walk(strictParse(code), {
				visit: "Declaration",
				enter(node) {
					result ??= lexer.matchDeclaration(node);
				},
			});

			return result;
		}

		const valid = [
			".a { color: $primary; }",
			".a { color: colors.$primary; }",
			".a { border: 1px solid $c; }",
			".a { width: math.div(100%, 3); }",
			".a { width: calc(100% - #{$g}); }",
			".a { color: rgba($c, 0.5); }",
			".a { color: red; }",
			".a { width: 1px; }",
		];

		for (const code of valid) {
			it(`should accept ${code}`, () => {
				assert.strictEqual(matchFirstDeclaration(code).error, null);
			});
		}

		const invalid = [".a { color: bogus; }", ".a { width: notalength; }"];

		for (const code of invalid) {
			it(`should reject ${code}`, () => {
				assert.ok(matchFirstDeclaration(code).error);
			});
		}

		it("should accept every SCSS at-rule prelude", () => {
			const code = [
				'@use "sass:math";',
				'@forward "x" show $a;',
				'@import "a", "b";',
				"@mixin m($a) { color: red; }",
				"@function f($a) { color: red; }",
				".a { @include m(1); }",
				".a { @extend .b !optional; }",
				"@mixin n { @content; }",
				".a { @if $x { color: red; } @else { color: blue; } }",
				"@each $k in $l { .a { b: c; } }",
				"@for $i from 1 through 3 { .a { b: c; } }",
				"@while $i { .a { b: c; } }",
				"@at-root { .a { b: c; } }",
				'.a { @debug "x"; @warn "x"; @error "x"; }',
			].join("\n");

			walk(strictParse(code), {
				visit: "Atrule",
				enter(node) {
					const { error } = lexer.matchAtrulePrelude(
						node.name,
						node.prelude,
					);

					assert.strictEqual(
						error,
						null,
						`@${node.name}: ${error?.message}`,
					);
				},
			});
		});
	});

	describe("CSS compatibility", () => {
		const css = [
			'@charset "utf-8";',
			'@import url("a.css") layer(base) supports(display: grid) screen and (min-width: 400px);',
			"@media screen and (min-width: 100px), print { .a > .b + .c ~ .d { color: red; } }",
			":root { --x: 1px; --y: { a: b }; }",
			'a:not(.b):nth-child(2n+1)::after { content: "x"; }',
			'@font-face { font-family: "X"; src: url(a.woff2) format("woff2"); }',
			"@keyframes spin { from { transform: rotate(0) } to { transform: rotate(360deg) } }",
			".hack { *zoom: 1; }",
			"@layer base, components;",
			'.grid { grid-template-areas: "a b"; grid-area: 1 / 2 / 3 / 4; }',
			".a { background: url(http://example.com/a.png) no-repeat; }",
		].join("\n");

		/*
		 * Plain `parse` is used here rather than `strictParse` because CSSTree
		 * recovers from a few things in this sample on its own. What matters is
		 * that SCSS recovers from exactly the same ones.
		 */
		it("should generate the same output as plain CSS", () => {
			assert.strictEqual(
				generate(parse(css)),
				cssGenerate(cssParse(css)),
			);
		});

		it("should recover from the same things as plain CSS", () => {
			const scssErrors = [];
			const cssErrors = [];
			const code = `${css}\n.broken { color red; }`;

			parse(code, {
				onParseError(error) {
					scssErrors.push(error.message);
				},
			});
			cssParse(code, {
				onParseError(error) {
					cssErrors.push(error.message);
				},
			});

			assert.ok(scssErrors.length > 0);
			assert.deepStrictEqual(scssErrors, cssErrors);
		});
	});

	describe("Fixture", () => {
		it("should parse without errors", async () => {
			const code = await fs.readFile(fixtureFilename, "utf8");
			const errors = [];

			const ast = parse(code, {
				filename: fixtureFilename,
				positions: true,
				onParseError(error) {
					errors.push(error);
				},
			});

			assert.deepStrictEqual(
				errors.map(
					error => `${error.line}:${error.column} ${error.message}`,
				),
				[],
			);

			assert.strictEqual(lexer.checkStructure(ast), false);
		});

		it("should regenerate to a stable result", async () => {
			const code = await fs.readFile(fixtureFilename, "utf8");

			roundTrip(code);
		});
	});
});
