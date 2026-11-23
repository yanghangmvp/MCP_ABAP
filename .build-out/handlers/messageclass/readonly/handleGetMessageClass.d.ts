/**
 * GetMessageClass Handler - Read an ABAP message class (MSAG) and its messages.
 * ADT: GET /sap/bc/adt/messageclass/{name}. No adt-clients wrapper.
 */
import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "GetMessageClass";
    readonly available_in: readonly ["onprem", "cloud", "legacy"];
    readonly description: "Operation: Read. Subject: MessageClass. Retrieve an ABAP message class (MSAG) with its message numbers and short texts.";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly message_class_name: {
                readonly type: "string";
                readonly description: "Message class name (e.g., ZMY_MSG).";
            };
            readonly version: {
                readonly type: "string";
                readonly description: "Version to read: \"active\" (default) or \"inactive\".";
                readonly enum: readonly ["active", "inactive"];
            };
        };
        readonly required: readonly ["message_class_name"];
    };
};
interface GetMessageClassArgs {
    message_class_name: string;
    version?: 'active' | 'inactive';
}
export declare function handleGetMessageClass(context: HandlerContext, args: GetMessageClassArgs): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: any;
    }[];
}>;
export {};
//# sourceMappingURL=handleGetMessageClass.d.ts.map