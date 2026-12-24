// Starts QUnit and reports each result to ui/test/run.mjs.
sap.ui.define([], () => {
	"use strict";
	/* global QUnit */
	// Read by QUnit while it loads, so it waits until the tests are defined.
	window.QUnit = { config: { autostart: false, reorder: false } };
	const suite = new URLSearchParams(window.location.search).get("suite");
	sap.ui.require(["sap/ui/thirdparty/qunit-2"], () => {
		QUnit.testDone(({ name, failed, assertions, runtime }) => window.testDone?.({
			name: `${name} (${(runtime / 1000).toFixed(1)} s)`, failed, messages: assertions.filter((a) => !a.result).map((a) => String(a.message ?? `${a.expected} expected, ${a.actual} found`).slice(0, 260))
		}));
		QUnit.done((result) => window.testsDone?.(result));
		sap.ui.require([`lease/test/${suite}`], () => QUnit.start());
	});
});
