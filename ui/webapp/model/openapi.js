sap.ui.define([], () => {
	"use strict";

	/* Turns the description of the interface for ERPs into what the API library shows. */

	const METHODS = ["get", "post", "put", "patch", "delete"];

	return {
		/** @param {object} doc the OpenAPI document @param {string} base address of this installation, for the examples */
		endpoints(doc, base) {
			const resolve = (part) => (part?.$ref ? part.$ref.slice(2).split("/").reduce((at, name) => at[name], doc) : part) ?? {};
			const typeOf = (schema) => [schema.type ?? "object"].flat().filter((t) => t !== "null").join(", ") + (schema.format ? ` (${schema.format})` : "");
			const rules = (schema) => [schema.description, schema.enum ? schema.enum.join(" · ") : "", schema.maxLength ? `≤ ${schema.maxLength}` : ""].filter(Boolean).join(" ");

			/** Every field of a body or an answer, with the path to it. */
			const fields = (part, prefix = "", isSent = false) => {
				const schema = resolve(part);
				if (schema.type === "array") return fields(schema.items, `${prefix}[]`, isSent);
				return Object.entries(schema.properties ?? {}).filter(([, inner]) => !isSent || !inner.readOnly).flatMap(([name, inner]) => {
					const own = resolve(inner);
					const path = prefix ? `${prefix}.${name}` : name;
					const isNested = own.properties || (own.type === "array" && resolve(own.items).properties);
					return [{ name: path, type: typeOf(own), isRequired: Boolean(schema.required?.includes(name)), text: rules(own) }, ...(isNested ? fields(own, path, isSent) : [])];
				});
			};
			const example = (part, name = "") => {
				const schema = resolve(part);
				const type = [schema.type].flat()[0];
				if (schema.examples) return schema.examples[0];
				if (schema.enum) return schema.enum[0];
				if (type === "array") return [example(schema.items, name)];
				if (schema.properties) {
					const sent = Object.entries(schema.properties).filter(([, inner]) => !inner.readOnly);
					return Object.fromEntries(sent.filter(([key]) => !schema.required || schema.required.includes(key) || sent.length <= 6).map(([key, inner]) => [key, example(inner, key)]));
				}
				if (type === "integer") return 1;
				if (type === "boolean") return true;
				if (schema.format === "date") return "2027-01-31";
				if (schema.format === "date-time") return "2027-01-31T08:00:00Z";
				return { companyCode: "1000", journal: "JE-000001", documentNo: "1900000001", message: "" }[name] ?? "…";
			};
			const bodyOf = (part) => resolve(part)?.content?.["application/json"]?.schema;

			return Object.entries(doc.paths).flatMap(([path, methods]) => METHODS.filter((method) => methods[method]).map((method) => {
				const { tags = [], summary, description = "", parameters = [], requestBody, responses } = methods[method];
				const body = bodyOf(requestBody);
				const success = Object.keys(responses).find((status) => status.startsWith("2"));
				const lines = [`curl -X ${method.toUpperCase()} "${new URL(path.slice(1), base).href.replace("%7Bid%7D", "1")}"`, "-H \"Authorization: Bearer YOUR_TOKEN\""];
				if (body) lines.push("-H \"Content-Type: application/json\"", `-d '${JSON.stringify(example(body), null, 2)}'`);
				return {
					key: `${method} ${path}`, method: method.toUpperCase(), path, tag: tags[0] ?? "", summary, description,
					parameters: parameters.map((p) => ({ name: p.name, type: typeOf(p.schema), isRequired: Boolean(p.required), text: [p.description, p.schema.default === undefined ? "" : `= ${p.schema.default}`].filter(Boolean).join(" ") })),
					body: body ? fields(body, "", true) : [], answer: success ? fields(bodyOf(responses[success])) : [], answerText: success ? `${success}: ${resolve(responses[success]).description}` : "",
					example: lines.join(" \\\n  ")
				};
			}));
		}
	};
});
