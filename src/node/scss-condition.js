/**
 * @fileoverview Overrides `Condition` parsing so that variables and
 * interpolation can appear inside media, container, and supports conditions.
 * @author Nicholas C. Zakas
 */

//-----------------------------------------------------------------------------
// Imports
//-----------------------------------------------------------------------------

import { tokenTypes } from "../token-types.js";
import {
	EQUALS_SIGN,
	GREATER_THAN_SIGN,
	LESS_THAN_SIGN,
	SOLIDUS,
} from "../char-codes.js";
import {
	getOffsetAfterBlock,
	isInterpolationStart,
	isVariableStart,
} from "../util/parser.js";

//-----------------------------------------------------------------------------
// Type Definitions
//-----------------------------------------------------------------------------

/**
 * @import { NodeSyntaxConfig } from "@eslint/css-tree";
 */

//-----------------------------------------------------------------------------
// Helpers
//-----------------------------------------------------------------------------

const likelyFeatureToken = new Set([
	tokenTypes.Colon,
	tokenTypes.RightParenthesis,
	tokenTypes.EOF,
]);

const comparisonSigns = [LESS_THAN_SIGN, GREATER_THAN_SIGN, EQUALS_SIGN];

/**
 * Determines if a function call is followed by a comparison or a ratio slash,
 * making it the first operand of a range such as `(calc(1px + 2px) < width)`
 * or `(calc(16) / 9 < aspect-ratio)`.
 * @this {any}
 * @param {number} offset The offset of the function token.
 * @returns {boolean} `true` when the function starts a range.
 */
function isRangeOperand(offset) {
	const next = getOffsetAfterBlock(this, offset);

	if (next === -1) {
		return false;
	}

	return (
		this.isDelim(SOLIDUS, next) ||
		comparisonSigns.some(code => this.isDelim(code, next))
	);
}

/**
 * Determines if a parenthesis opens a grouped condition, which is one that
 * starts with `((`, `(fn(` without a following range operator, `(not (`, or
 * `(not fn(`. These can't be a feature, range, or declaration, so trying
 * those first would only report spurious errors.
 * @this {any}
 * @param {string} kind The kind of condition being parsed.
 * @returns {boolean} `true` when a grouped condition starts here.
 */
function isGroupedConditionStart(kind) {
	switch (this.lookupTypeNonSC(1)) {
		case tokenTypes.LeftParenthesis:
			return true;

		case tokenTypes.Function:
			return (
				kind === "supports" ||
				!isRangeOperand.call(this, this.lookupOffsetNonSC(1))
			);

		case tokenTypes.Ident: {
			const nextType = this.lookupTypeNonSC(2);

			return (
				nextType === tokenTypes.LeftParenthesis ||
				nextType === tokenTypes.Function
			);
		}

		default:
			return false;
	}
}

/**
 * Parses a grouped condition without first attempting a declaration or range.
 * @this {any}
 * @param {string} kind The kind of condition being parsed.
 * @returns {any} The nested condition.
 */
function nestedCondition(kind) {
	this.eat(tokenTypes.LeftParenthesis);
	const result = this.Condition(kind);
	this.eat(tokenTypes.RightParenthesis);
	return result;
}

/**
 * Parses a parenthesized term as either a feature or a feature range.
 * @this {any}
 * @param {string} kind The kind of condition being parsed.
 * @returns {any} The parsed node.
 */
function featureOrRange(kind) {
	if (
		this.lookupTypeNonSC(1) === tokenTypes.Ident &&
		likelyFeatureToken.has(this.lookupTypeNonSC(2))
	) {
		return this.Feature(kind);
	}

	return this.FeatureRange(kind);
}

/**
 * Reads a brace block as an opaque style-query value component.
 * @this {any}
 * @returns {any} The raw block.
 */
function styleValueBlock() {
	const start = this.tokenStart;
	const closeIndex = this.getBlockTokenPairIndex(this.tokenIndex);

	if (closeIndex === -1) {
		this.error("Unterminated style query block");
	}

	// The token stream can pair the braces even if a stray closer is inside.
	while (this.tokenIndex < closeIndex) {
		if (
			this.isBlockCloserTokenType(this.tokenType) &&
			this.getBlockTokenPairIndex(this.tokenIndex) === -1
		) {
			this.error("Unexpected closing token in style query block");
		}

		this.next();
	}

	this.eat(tokenTypes.RightCurlyBracket);

	return {
		type: "Raw",
		loc: this.getLocation(start, this.tokenStart),
		value: this.substrToCursor(start),
	};
}

/**
 * Parses a container style query as GeneralEnclosed with a local value scope.
 * @this {any}
 * @param {string} kind The kind of condition being parsed.
 * @returns {any} The general-enclosed style query.
 */
function styleQuery(kind) {
	const valueScope = this.scope.Value;
	const { loc, name, children } = this.Function(
		(/** @type {any} */ recognizer) => {
			const start = this.tokenIndex;

			return this.parseWithFallback(
				() => {
					const nodes = this.readSequence(recognizer);

					if (!this.eof && !this.isBalanceEdge(start)) {
						this.error();
					}

					return nodes;
				},
				() => this.createSingleNodeList(this.Raw(null, false)),
			);
		},
		{
			...valueScope,
			/** @this {any} */
			getNode(/** @type {any} */ context) {
				return this.tokenType === tokenTypes.LeftCurlyBracket
					? styleValueBlock.call(this)
					: valueScope.getNode.call(this, context);
			},
		},
	);

	return { type: "GeneralEnclosed", loc, kind, function: name, children };
}

/** @type {Record<string, (this: any, kind: string) => any>} */
const parentheses = {
	media: featureOrRange,
	container: featureOrRange,

	/** @this {any} */
	supports() {
		return this.SupportsDeclaration();
	},
};

//-----------------------------------------------------------------------------
// Exports
//-----------------------------------------------------------------------------

export const name = "Condition";

/** @type {NodeSyntaxConfig["structure"]} */
export const structure = {
	kind: String,
	children: [
		[
			"Identifier",
			"Feature",
			"FeatureFunction",
			"FeatureRange",
			"SupportsDeclaration",
			"Condition",
			"GeneralEnclosed",
			"ScssVariable",
			"ScssInterpolation",
		],
	],
};

/**
 * Parses a condition.
 * @this {any}
 * @param {string} [kind] The kind of condition being parsed.
 * @returns {any} The `Condition` node.
 */
export function parse(kind = "media") {
	const children = this.createList();

	scan: while (!this.eof) {
		switch (this.tokenType) {
			case tokenTypes.Comment:
			case tokenTypes.WhiteSpace:
				this.next();
				continue;

			case tokenTypes.Ident:
				if (isVariableStart(this)) {
					children.push(this.ScssVariable());
				} else {
					children.push(this.Identifier());
				}
				break;

			case tokenTypes.Delim:
				if (isInterpolationStart(this)) {
					children.push(this.ScssInterpolation());
					break;
				}

				if (isVariableStart(this)) {
					children.push(this.ScssVariable());
					break;
				}

				break scan;

			case tokenTypes.LeftParenthesis: {
				if (isGroupedConditionStart.call(this, kind)) {
					children.push(
						this.parseWithFallback(
							() => nestedCondition.call(this, kind),
							() => this.GeneralEnclosed(kind),
						),
					);
					break;
				}

				let term = this.parseWithFallback(
					() => parentheses[kind].call(this, kind),
					() => null,
				);

				if (!term) {
					term = this.parseWithFallback(
						() => nestedCondition.call(this, kind),
						() => this.GeneralEnclosed(kind),
					);
				}

				children.push(term);
				break;
			}

			case tokenTypes.Function: {
				const functionName = this.substring(
					this.tokenStart,
					this.tokenEnd - 1,
				).toLowerCase();

				if (kind === "container" && functionName === "style") {
					children.push(styleQuery.call(this, kind));
					break;
				}

				/*
				 * Container functions stay general-enclosed: a declaration can't
				 * represent SCSS forms such as `style(--flag)` or `style($query)`.
				 * Other registered features, like `selector()`, stay structured.
				 */
				const isFeature =
					kind !== "container" &&
					typeof this.features[kind]?.[functionName] === "function";

				children.push(
					isFeature
						? this.FeatureFunction(kind)
						: this.GeneralEnclosed(kind),
				);
				break;
			}

			default:
				break scan;
		}
	}

	if (Array.isArray(children) ? children.length === 0 : children.isEmpty) {
		this.error("Condition is expected");
	}

	return {
		type: name,
		loc: this.getLocationFromList(children),
		kind,
		children,
	};
}

/**
 * Generates the source text for a condition.
 * @this {any}
 * @param {any} node The node to generate.
 * @returns {void}
 */
export function generate(node) {
	node.children.forEach((/** @type {any} */ child) => {
		if (child.type === "Condition") {
			this.token(tokenTypes.LeftParenthesis, "(");
			this.node(child);
			this.token(tokenTypes.RightParenthesis, ")");
		} else {
			this.node(child);
		}
	});
}
