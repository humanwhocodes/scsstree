/**
 * @fileoverview Overrides `FeatureRange` parsing so function-led ratio
 * operands such as `calc(16) / 9` are detected via lookahead rather than
 * `parseWithFallback`, which would otherwise emit a spurious parse error.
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
import { getOffsetAfterBlock } from "../util/parser.js";

//-----------------------------------------------------------------------------
// Type Definitions
//-----------------------------------------------------------------------------

/**
 * @import { NodeSyntaxConfig } from "@eslint/css-tree";
 */

//-----------------------------------------------------------------------------
// Helpers
//-----------------------------------------------------------------------------

/**
 * Reads a single operand of a feature range.
 * @this {any}
 * @returns {any} The parsed operand node.
 */
function readTerm() {
	this.skipSC();

	switch (this.tokenType) {
		case tokenTypes.Number:
			if (this.isDelim(SOLIDUS, this.lookupOffsetNonSC(1))) {
				return this.Ratio();
			}

			return this.Number();

		case tokenTypes.Dimension:
			return this.Dimension();

		case tokenTypes.Ident:
			return this.Identifier();

		case tokenTypes.Function: {
			const next = getOffsetAfterBlock(this);

			if (next !== -1 && this.isDelim(SOLIDUS, next)) {
				return this.Ratio();
			}

			return this.Function(this.readSequence, this.scope.Value);
		}

		default:
			this.error("Number, dimension, ratio or identifier is expected");
	}
}

/**
 * Reads a comparison operator in a feature range.
 * @this {any}
 * @param {boolean} [expectColon] Whether a colon would also be valid here.
 * @returns {string} The comparison operator text.
 */
function readComparison(expectColon) {
	this.skipSC();

	if (this.isDelim(LESS_THAN_SIGN) || this.isDelim(GREATER_THAN_SIGN)) {
		const value = this.source[this.tokenStart];

		this.next();

		if (this.isDelim(EQUALS_SIGN)) {
			this.next();
			return `${value}=`;
		}

		return value;
	}

	if (this.isDelim(EQUALS_SIGN)) {
		this.next();
		return "=";
	}

	return this.error(
		`Expected ${expectColon ? '":", ' : ""}"<", ">", "=" or ")"`,
	);
}

//-----------------------------------------------------------------------------
// Exports
//-----------------------------------------------------------------------------

export const name = "FeatureRange";

/** @type {NodeSyntaxConfig["structure"]} */
export const structure = {
	kind: String,
	left: ["Identifier", "Number", "Dimension", "Ratio", "Function"],
	leftComparison: String,
	middle: ["Identifier", "Number", "Dimension", "Ratio", "Function"],
	rightComparison: [String, null],
	right: ["Identifier", "Number", "Dimension", "Ratio", "Function", null],
};

/**
 * Parses a media or container feature range.
 * @this {any}
 * @param {string} [kind] The kind of feature range being parsed.
 * @returns {any} The `FeatureRange` node.
 */
export function parse(kind = "unknown") {
	const start = this.tokenStart;

	this.skipSC();
	this.eat(tokenTypes.LeftParenthesis);

	const left = readTerm.call(this);
	const leftComparison = readComparison.call(
		this,
		left.type === "Identifier",
	);
	const middle = readTerm.call(this);
	let rightComparison = null;
	let right = null;

	if (this.lookupNonWSType(0) !== tokenTypes.RightParenthesis) {
		rightComparison = readComparison.call(this);
		right = readTerm.call(this);
	}

	this.skipSC();
	this.eat(tokenTypes.RightParenthesis);

	return {
		type: name,
		loc: this.getLocation(start, this.tokenStart),
		kind,
		left,
		leftComparison,
		middle,
		rightComparison,
		right,
	};
}

/**
 * Generates the source text for a feature range.
 * @this {any}
 * @param {any} node The node to generate.
 * @returns {void}
 */
export function generate(node) {
	this.token(tokenTypes.LeftParenthesis, "(");
	this.node(node.left);
	this.tokenize(node.leftComparison);
	this.node(node.middle);

	if (node.right) {
		this.tokenize(node.rightComparison);
		this.node(node.right);
	}

	this.token(tokenTypes.RightParenthesis, ")");
}
