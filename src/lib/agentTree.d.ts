export function agentTree<T extends {roomId:string;parentAgentRoomId?:string;name?:string}>(rooms:T[]):(T & {agentTreeDepth:number;parentAgentName?:string;agentTreeLast:boolean;agentTreeHasChildren:boolean;agentTreeRails:boolean[]})[]
export function needsYouFirst<T extends {roomId:string;parentAgentRoomId?:string}>(rooms:T[],needsYou:(roomId:string)=>boolean):T[]
