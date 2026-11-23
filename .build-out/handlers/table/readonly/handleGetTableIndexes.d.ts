import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "GetTableIndexes";
    readonly available_in: readonly ["onprem", "cloud"];
    readonly description: string;
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly table_name: {
                readonly type: "string";
                readonly description: "Table name (e.g., ZMY_TABLE).";
            };
            readonly include_fields: {
                readonly type: "boolean";
                readonly description: string;
            };
        };
        readonly required: readonly ["table_name"];
    };
};
interface Args {
    table_name: string;
    include_fields?: boolean;
}
export declare function handleGetTableIndexes(context: HandlerContext, args: Args): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: any;
    }[];
}>;
export {};
//# sourceMappingURL=handleGetTableIndexes.d.ts.map