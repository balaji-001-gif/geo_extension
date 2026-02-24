// Copyright (c) 2025, sudo potito and contributors
// Geo Extension — Web Address Integration
// Adds cascading State/City/County dropdowns to website-side address forms
// (webshop cart dialogs, web forms, etc.)

(function () {
	"use strict";

	const LEVEL_FIELDS = ["state", "county", "city"];
	const DEFAULT_COUNTRY = "India";
	const GEO_API = {
		get_levels: "geo_extension.geo_extension.locations.get_levels",
		get_options: "geo_extension.geo_extension.locations.get_level_options",
	};

	// Global geo state
	let _geo = { mode: "freeform", levels: [], map: {}, initialized: false };

	// ---------- API helper ----------
	function geo_call(method, args) {
		return new Promise((resolve, reject) => {
			frappe.call({
				method,
				args,
				async: true,
				callback: (r) => resolve(r.message || []),
				error: (e) => reject(e),
			});
		});
	}

	// ---------- Main: Watch for address fields ----------
	frappe.ready(function () {
		// Try immediately
		setTimeout(() => _try_init(), 1000);

		// Also watch for dynamically added dialogs/forms
		const observer = new MutationObserver(function () {
			if (!_geo.initialized) {
				_try_init();
			}
		});

		observer.observe(document.body, {
			childList: true,
			subtree: true,
		});

		// Also hook into frappe.ui.Dialog if available
		_hook_dialog();
	});

	// ---------- Hook into frappe.ui.Dialog.show ----------
	function _hook_dialog() {
		if (!frappe.ui || !frappe.ui.Dialog) return;

		const origShow = frappe.ui.Dialog.prototype.show;
		frappe.ui.Dialog.prototype.show = function () {
			origShow.apply(this, arguments);

			// Check if this dialog has address fields after showing
			const dlg = this;
			setTimeout(() => {
				if (dlg.fields_dict && dlg.fields_dict.country && dlg.fields_dict.state) {
					_init_dialog_geo(dlg);
				}
			}, 300);
		};
	}

	// ---------- Init for Frappe Dialog ----------
	function _init_dialog_geo(dlg) {
		_geo = { mode: "freeform", levels: [], map: {}, initialized: true };

		// Get current country value
		let country = dlg.get_value("country");

		// Auto-set country to India if empty
		if (!country) {
			dlg.set_value("country", DEFAULT_COUNTRY);
			country = DEFAULT_COUNTRY;
		}

		// Watch for country changes
		if (dlg.fields_dict.country) {
			// Use frappe's onchange
			const orig_onchange = dlg.fields_dict.country.df.onchange;
			dlg.fields_dict.country.df.onchange = function () {
				if (orig_onchange) orig_onchange.call(this);
				const new_country = dlg.get_value("country");
				_on_dialog_country_change(dlg, new_country);
			};

			// Also listen for input changes
			if (dlg.fields_dict.country.$input) {
				dlg.fields_dict.country.$input.off("change.geo");
				dlg.fields_dict.country.$input.on("change.geo", function () {
					setTimeout(() => {
						const val = dlg.get_value("country");
						_on_dialog_country_change(dlg, val);
					}, 200);
				});
			}
		}

		// Init with the country (auto-set or existing)
		_on_dialog_country_change(dlg, country);
	}

	async function _on_dialog_country_change(dlg, country) {
		// Clear all level fields
		for (const f of LEVEL_FIELDS) {
			if (dlg.fields_dict[f]) {
				dlg.set_value(f, "");
				_set_dlg_options(dlg, f, []);
			}
		}

		if (!country) {
			_geo = { mode: "freeform", levels: [], map: {}, initialized: true };
			return;
		}

		let levels = [];
		try {
			levels = (await geo_call(GEO_API.get_levels, { country })) || [];
		} catch (e) {
			console.log("Geo Extension: no levels for", country, e);
			return;
		}

		if (!levels.length) {
			_geo = { mode: "freeform", levels: [], map: {}, initialized: true };
			return;
		}

		_geo = { mode: "guided", levels, map: {}, initialized: true };

		// Fetch first level options
		const first_field = levels[0].target_field;
		try {
			const options = await geo_call(GEO_API.get_options, {
				country,
				level_index: 1,
			});
			_set_dlg_options(dlg, first_field, options);
		} catch (e) {
			console.log("Geo Extension: error fetching level 1", e);
		}

		// Attach cascading handlers
		_attach_dlg_cascading(dlg, levels, country);
	}

	function _attach_dlg_cascading(dlg, levels, country) {
		for (let i = 0; i < levels.length; i++) {
			const fieldname = levels[i].target_field;
			const ctrl = dlg.fields_dict[fieldname];
			if (!ctrl) continue;

			// Remove old handlers
			if (ctrl.$input) {
				ctrl.$input.off("change.geo_cascade");
				ctrl.$input.on("change.geo_cascade", async function () {
					// Small delay to let frappe update the value
					await new Promise((r) => setTimeout(r, 100));
					const val = dlg.get_value(fieldname);

					// Clear downstream
					for (let j = i + 1; j < levels.length; j++) {
						const ds = levels[j].target_field;
						if (dlg.fields_dict[ds]) {
							dlg.set_value(ds, "");
							_set_dlg_options(dlg, ds, []);
						}
					}

					if (!val) return;
					const next = levels[i + 1];
					if (!next) return;

					const code = (_geo.map[fieldname] || {})[val] || val;

					try {
						const rows = await geo_call(GEO_API.get_options, {
							country,
							level_index: i + 2,
							parent_code: code,
						});
						_set_dlg_options(dlg, next.target_field, rows);
					} catch (e) {
						console.log("Geo Extension: cascade error", e);
					}
				});
			}

			// Also hook onchange on the field definition
			const orig = ctrl.df.onchange;
			ctrl.df.onchange = async function () {
				if (orig) orig.call(this);
				const val = dlg.get_value(fieldname);

				for (let j = i + 1; j < levels.length; j++) {
					const ds = levels[j].target_field;
					if (dlg.fields_dict[ds]) {
						dlg.set_value(ds, "");
						_set_dlg_options(dlg, ds, []);
					}
				}

				if (!val) return;
				const next = levels[i + 1];
				if (!next) return;

				const code = (_geo.map[fieldname] || {})[val] || val;

				try {
					const rows = await geo_call(GEO_API.get_options, {
						country,
						level_index: i + 2,
						parent_code: code,
					});
					_set_dlg_options(dlg, next.target_field, rows);
				} catch (e) {
					console.log("Geo Extension: cascade error", e);
				}
			};
		}
	}

	function _set_dlg_options(dlg, fieldname, rows) {
		const ctrl = dlg.fields_dict[fieldname];
		if (!ctrl) return;

		const labels = (rows || []).map((r) => r.label);
		const map = {};
		for (const r of rows || []) map[r.label] = r.value;

		_geo.map[fieldname] = map;

		// Try multiple ways to set autocomplete
		if (typeof ctrl.set_data === "function") {
			// Frappe Autocomplete / Data field with set_data
			ctrl.set_data(labels);
		} else if (ctrl.awesomplete) {
			ctrl.awesomplete.list = labels;
		} else if (ctrl.$input && ctrl.$input[0] && ctrl.$input[0].awesomplete) {
			ctrl.$input[0].awesomplete.list = labels;
		}

		// Also set as HTML5 datalist fallback
		if (ctrl.$input && ctrl.$input.length) {
			_setup_datalist(ctrl.$input, fieldname, labels);
		}
	}

	// ---------- Init for regular web pages (non-dialog) ----------
	function _try_init() {
		// Check for address form fields in the page
		const $country = $(
			'[data-fieldname="country"] input, ' +
			'input[data-fieldname="country"], ' +
			'select[data-fieldname="country"], ' +
			'.frappe-control[data-fieldname="country"] input'
		);

		const $state = $(
			'[data-fieldname="state"] input, ' +
			'input[data-fieldname="state"], ' +
			'.frappe-control[data-fieldname="state"] input'
		);

		if (!$country.length || !$state.length) return;

		_geo.initialized = true;

		$country.off("change.geo_web");
		$country.on("change.geo_web", function () {
			const val = $(this).val();
			_on_web_country_change(val);
		});

		// Auto-set country to India if empty, otherwise use existing
		let initial = $country.val();
		if (!initial) {
			$country.val(DEFAULT_COUNTRY).trigger("change");
			initial = DEFAULT_COUNTRY;
		}
		_on_web_country_change(initial);
	}

	async function _on_web_country_change(country) {
		// Clear fields
		for (const f of LEVEL_FIELDS) {
			_get_web_input(f).val("");
			_remove_datalist(f);
		}

		if (!country) return;

		let levels = [];
		try {
			levels = (await geo_call(GEO_API.get_levels, { country })) || [];
		} catch (e) {
			return;
		}

		if (!levels.length) return;

		_geo = { mode: "guided", levels, map: {}, initialized: true };

		// Fetch first level
		const first = levels[0].target_field;
		try {
			const options = await geo_call(GEO_API.get_options, {
				country,
				level_index: 1,
			});
			_set_web_options(first, options);
		} catch (e) {
			return;
		}

		// Attach cascading
		for (let i = 0; i < levels.length; i++) {
			const fieldname = levels[i].target_field;
			const $input = _get_web_input(fieldname);

			$input.off("change.geo_cascade");
			$input.on("change.geo_cascade", async function () {
				const val = $(this).val();

				for (let j = i + 1; j < levels.length; j++) {
					const ds = levels[j].target_field;
					_get_web_input(ds).val("");
					_remove_datalist(ds);
				}

				if (!val) return;
				const next = levels[i + 1];
				if (!next) return;

				const code = (_geo.map[fieldname] || {})[val] || val;

				try {
					const rows = await geo_call(GEO_API.get_options, {
						country,
						level_index: i + 2,
						parent_code: code,
					});
					_set_web_options(next.target_field, rows);
				} catch (e) {
					console.log("Geo Extension: web cascade error", e);
				}
			});
		}
	}

	function _get_web_input(fieldname) {
		return $(
			'[data-fieldname="' + fieldname + '"] input, ' +
			'input[data-fieldname="' + fieldname + '"], ' +
			'.frappe-control[data-fieldname="' + fieldname + '"] input'
		);
	}

	function _set_web_options(fieldname, rows) {
		const labels = (rows || []).map((r) => r.label);
		const map = {};
		for (const r of rows || []) map[r.label] = r.value;
		_geo.map[fieldname] = map;

		const $input = _get_web_input(fieldname);
		if ($input.length) {
			_setup_datalist($input, fieldname, labels);

			// Also try awesomplete if available
			if ($input[0] && $input[0].awesomplete) {
				$input[0].awesomplete.list = labels;
			}
		}
	}

	// ---------- HTML5 Datalist helper ----------
	function _setup_datalist($input, fieldname, options) {
		const listId = "geo-dl-" + fieldname;
		_remove_datalist(fieldname);

		if (!options || !options.length) {
			$input.removeAttr("list");
			return;
		}

		const $datalist = $('<datalist id="' + listId + '"></datalist>');
		for (const opt of options) {
			$datalist.append($('<option value="' + opt.replace(/"/g, "&quot;") + '">'));
		}

		$("body").append($datalist);
		$input.attr("list", listId);
		$input.attr("autocomplete", "off");
	}

	function _remove_datalist(fieldname) {
		$("#geo-dl-" + fieldname).remove();
	}
})();
