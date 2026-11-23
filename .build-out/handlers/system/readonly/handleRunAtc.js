"use strict";
/**
 * RunAtc Handler - Run ABAP Test Cockpit (ATC) checks on one or more objects / packages
 *
 * Uses the ADT ATC REST endpoints directly (no adt-clients support yet):
 *   1. GET  /sap/bc/adt/atc/customizing                  -> default check variant (if none given)
 *   2. POST /sap/bc/adt/atc/worklists?checkVariant=...   -> worklist id (plain text)
 *   3. POST /sap/bc/adt/atc/runs?worklistId=...          -> executes ATC run (blocking)
 *   4. GET  /sap/bc/adt/atc/worklists/{id}               -> findings
 *
 * Flow and field coverage aligned with abap-adt-api (atcCheckVariant/createAtcRun/
 * atcWorklists), plus multi-object object sets in a single run.
 *
 * Read-only from a development-object perspective: ATC creates a server-side
 * worklist but never modifies checked objects.
 *
 * Deliberately NOT implemented: exemption requests (atcRequestExemption etc.) —
 * suppressing findings must stay a human decision.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleRunAtc = handleRunAtc;
const atcParser_1 = require("../../../lib/atcParser");
const utils_1 = require("../../../lib/utils");
exports.TOOL_DEFINITION = {
    name: 'RunAtc',
    available_in: ['onprem', 'cloud'],
    description: '[analysis] Run ABAP Test Cockpit (ATC) checks on one or more objects/packages in a single run and return the findings (priority, check, message, location, quickfix info). Does not modify any checked object. Provide object_uri(s), or object_name + object_type, or an objects array. If check_variant is omitted, the system default ATC variant is used. Returns worklist_id — pass it to GetAtcWorklist to re-read findings later without re-running.',
    inputSchema: {
        type: 'object',
        properties: {
            object_name: {
                type: 'string',
                description: 'Name of a single object or package to check (e.g. YMFGR001 or YI_MFGR001_001). Used together with object_type.',
            },
            object_type: {
                type: 'string',
                enum: [
                    'package',
                    'view',
                    'class',
                    'interface',
                    'program',
                    'function_group',
                    'behavior_definition',
                    'metadata_extension',
                    'service_definition',
                    'table',
                    'structure',
                ],
                description: 'Type of the object referenced by object_name. "view" = CDS view (DDLS), "package" checks all objects in the package.',
            },
            objects: {
                type: 'array',
                description: 'Multiple objects to check in ONE ATC run. Each item: {object_name, object_type}.',
                items: {
                    type: 'object',
                    properties: {
                        object_name: { type: 'string' },
                        object_type: { type: 'string' },
                    },
                    required: ['object_name', 'object_type'],
                },
            },
            object_uris: {
                type: 'array',
                description: 'Full ADT object URIs (e.g. /sap/bc/adt/ddic/ddl/sources/yi_mfgr001_001). Overrides name/type inputs when provided.',
                items: { type: 'string' },
            },
            object_uri: {
                type: 'string',
                description: 'Single full ADT object URI (same as a 1-element object_uris).',
            },
            check_variant: {
                type: 'string',
                description: 'ATC check variant name. Default: the system default variant from ATC customizing.',
            },
            max_results: {
                type: 'number',
                description: 'Maximum number of findings to return. Default: 100.',
            },
            include_exempted: {
                type: 'boolean',
                description: 'Include exempted findings. Default: false.',
            },
        },
        required: [],
    },
};
const OBJECT_URI_TEMPLATES = {
    package: (n) => `/sap/bc/adt/packages/${n}`,
    view: (n) => `/sap/bc/adt/ddic/ddl/sources/${n}`,
    class: (n) => `/sap/bc/adt/oo/classes/${n}`,
    interface: (n) => `/sap/bc/adt/oo/interfaces/${n}`,
    program: (n) => `/sap/bc/adt/programs/programs/${n}`,
    function_group: (n) => `/sap/bc/adt/functions/groups/${n}`,
    behavior_definition: (n) => `/sap/bc/adt/bo/behaviordefinitions/${n}`,
    metadata_extension: (n) => `/sap/bc/adt/ddic/ddlx/sources/${n}`,
    service_definition: (n) => `/sap/bc/adt/ddic/srvd/sources/${n}`,
    table: (n) => `/sap/bc/adt/ddic/tables/${n}`,
    structure: (n) => `/sap/bc/adt/ddic/structures/${n}`,
};
function toUri(name, type) {
    const template = OBJECT_URI_TEMPLATES[type];
    if (!template) {
        throw new Error(`Unsupported object_type "${type}". Supported: ${Object.keys(OBJECT_URI_TEMPLATES).join(', ')}`);
    }
    return template((0, utils_1.encodeSapObjectName)(name.toLowerCase()));
}
async function handleRunAtc(context, args) {
    const { connection, logger } = context;
    try {
        const { object_name, object_type, objects, object_uris, object_uri, check_variant, max_results = 100, include_exempted = false, } = args ?? {};
        // Resolve the object URIs (priority: object_uris > object_uri > objects > name+type)
        let uris = [];
        if (object_uris?.length) {
            uris = object_uris;
        }
        else if (object_uri) {
            uris = [object_uri];
        }
        else if (objects?.length) {
            uris = objects.map((o) => toUri(o.object_name, o.object_type));
        }
        else if (object_name && object_type) {
            uris = [toUri(object_name, object_type)];
        }
        else {
            return (0, utils_1.return_error)(new Error('Provide object_uris / object_uri, or objects, or object_name together with object_type.'));
        }
        // 1. Resolve check variant (system default if none given)
        let variant = check_variant;
        if (!variant) {
            logger?.info('RunAtc: fetching default check variant from customizing');
            const customizingResp = await (0, utils_1.makeAdtRequestWithTimeout)(connection, '/sap/bc/adt/atc/customizing', 'GET', 'default', undefined, undefined, {
                Accept: 'application/vnd.sap.atc.customizing-v1+xml, application/xml',
            });
            const customizing = (0, atcParser_1.parseAtcCustomizing)(String(customizingResp.data));
            variant = customizing.system_check_variant ?? undefined;
            if (!variant) {
                return (0, utils_1.return_error)(new Error('Could not determine the system default ATC check variant; pass check_variant explicitly.'));
            }
            logger?.info(`RunAtc: default check variant = ${variant}`);
        }
        // 2. Create worklist for the variant -> id returned as plain text
        const worklistResp = await (0, utils_1.makeAdtRequestWithTimeout)(connection, '/sap/bc/adt/atc/worklists', 'POST', 'csrf', undefined, { checkVariant: variant }, { Accept: 'text/plain' });
        const worklistId = String(worklistResp.data).trim();
        if (!worklistId || worklistId.includes('<')) {
            return (0, utils_1.return_error)(new Error(`Unexpected worklist creation response: ${String(worklistResp.data).slice(0, 300)}`));
        }
        logger?.info(`RunAtc: worklist ${worklistId} (variant ${variant})`);
        // 3. Execute the ATC run (blocking; can take a while for packages)
        const runResp = await (0, utils_1.makeAdtRequestWithTimeout)(connection, '/sap/bc/adt/atc/runs', 'POST', 300000, // ATC on packages can take minutes
        (0, atcParser_1.buildAtcRunBody)(uris, max_results), { worklistId }, { Accept: 'application/xml', 'Content-Type': 'application/xml' });
        const runParsed = (0, atcParser_1.parseAtcXml)(String(runResp.data));
        const worklistRun = runParsed?.worklistRun ?? {};
        const runInfos = (0, atcParser_1.asArray)(worklistRun?.infos?.info).map((i) => ({
            type: i.type ?? i['@_type'],
            description: i.description ?? i['@_description'],
        }));
        const timestamp = worklistRun?.worklistTimestamp;
        // 4. Fetch the worklist findings
        const findingsResp = await (0, utils_1.makeAdtRequestWithTimeout)(connection, `/sap/bc/adt/atc/worklists/${worklistId}`, 'GET', 'long', undefined, {
            ...(timestamp ? { timestamp } : {}),
            includeExemptedFindings: include_exempted ? 'true' : 'false',
        }, { Accept: 'application/atc.worklist.v1+xml, application/xml' });
        const worklist = (0, atcParser_1.parseAtcWorklist)(String(findingsResp.data));
        logger?.info(`RunAtc: done — ${worklist.findings.length} finding(s) across ${worklist.objects.length} object(s)`);
        return (0, utils_1.return_response)({
            data: JSON.stringify({
                success: true,
                check_variant: variant,
                worklist_id: worklistId,
                worklist_timestamp: timestamp ?? worklist.worklist_timestamp,
                object_uris: uris,
                run_infos: runInfos,
                objects_checked: worklist.objects.length,
                objects: worklist.objects,
                finding_count: worklist.findings.length,
                findings_by_priority: (0, atcParser_1.findingsByPriority)(worklist.findings),
                findings: worklist.findings,
                message: worklist.findings.length === 0
                    ? 'ATC run completed with no findings'
                    : `ATC run completed with ${worklist.findings.length} finding(s)`,
            }, null, 2),
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
    }
    catch (error) {
        logger?.error(`RunAtc failed: ${error?.message || error}`);
        return (0, utils_1.return_error)(error);
    }
}
//# sourceMappingURL=handleRunAtc.js.map