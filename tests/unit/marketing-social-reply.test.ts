import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({row: {} as Record<string, unknown>, updates: [] as Record<string, unknown>[], allowed: true, provider: "zernio"}));
vi.mock("@/lib/channels/zernio/credentials",()=>({zernioBaseUrl:()=>"https://zernio.com/api"}));
vi.mock("@/lib/channels/marketing/store",()=>({getDecryptedConnectionForAuthorizedTarget:vi.fn(async()=>{if(!state.allowed) throw new Error("revogado");return {provider:state.provider,apiKey:"test"};})}));
vi.mock("@/lib/supabase/admin",()=>({createAdminClient:()=>({from:(table:string)=>{
 let patch:Record<string,unknown>|null=null;
 const query:Record<string,unknown>={select:()=>query,eq:()=>query,is:()=>query,update:(value:Record<string,unknown>)=>{patch=value;return query;},
 maybeSingle:async()=>{
 if(patch){state.updates.push(patch);Object.assign(state.row,patch);return {data:{id:"interaction"},error:null};}
 return {data:table==="marketing_social_interactions"?{...state.row}:table==="marketing_destination_grants"?{connection_id:"connection",destination_uuid:"dest"}:{remote_destination_id:"account"},error:null};},
 single:async()=>{if(patch){state.updates.push(patch);Object.assign(state.row,patch);}return {data:{...state.row},error:null};},
 then:(resolve:(value:{data:null;error:null})=>unknown)=>{if(patch){state.updates.push(patch);Object.assign(state.row,patch);}return Promise.resolve({data:null,error:null}).then(resolve);}};
 return query;
}})}));
import { checkDirectReplySupport } from "@/lib/channels/marketing/reply-capabilities";
import { replyToMarketingInteraction } from "@/lib/marketing/interactions";
const request={organizationId:"org",interactionId:"interaction",actorUserId:"user",replyText:"Resposta"};
beforeEach(()=>{state.allowed=true;state.provider="zernio";state.updates=[];state.row={id:"interaction",provider:"zernio",network:"instagram",interaction_kind:"comment",external_interaction_id:"comment",destination_grant_id:"grant",reply_context:{postId:"post"},reply_dispatch_key:null};vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({success:true,data:{commentId:"remote-reply"}}),{status:200})));});
describe("respostas sociais confirmadas",()=>{
 it("envia ao comentário autorizado e resolve só com recibo",async()=>{const result=await replyToMarketingInteraction(request);expect(fetch).toHaveBeenCalledWith("https://zernio.com/api/v1/inbox/comments/post",expect.objectContaining({method:"POST"}));expect(result).toMatchObject({reply_dispatch_status:"sent",resolution_status:"resolved",reply_receipt:{id:"remote-reply"}});});
 it("não envia quando a autorização foi revogada",async()=>{state.allowed=false;await expect(replyToMarketingInteraction(request)).rejects.toThrow("revogado");expect(fetch).not.toHaveBeenCalled();expect(state.updates).toEqual([]);});
 it("timeout preserva atendimento e impede repetição cega",async()=>{vi.mocked(fetch).mockRejectedValue(new Error("timeout"));await expect(replyToMarketingInteraction(request)).rejects.toThrow("não confirmou");expect(state.row.reply_dispatch_status).toBe("unknown");expect(state.row.resolution_status).toBeUndefined();await expect(replyToMarketingInteraction(request)).rejects.toThrow("sem confirmação");expect(fetch).toHaveBeenCalledTimes(1);});
 it("resposta repetida confirmada reutiliza recibo",async()=>{await replyToMarketingInteraction(request);await replyToMarketingInteraction(request);expect(fetch).toHaveBeenCalledTimes(1);});
 it("janela expirada não dispara",async()=>{state.row.reply_window_expires_at="2000-01-01T00:00:00Z";await expect(replyToMarketingInteraction(request)).rejects.toThrow("expirou");expect(fetch).not.toHaveBeenCalled();});
  it.each([
    ["maton", "facebook", "comment"],
    ["maton", "googlebusiness", "review"],
    ["zernio", "youtube", "dm"],
    ["zernio", "instagram", "mention"],
    ["zernio", "instagram", "unknown"],
    ["zernio", undefined, "comment"],
  ] as const)("oculta e recusa resposta sem suporte para %s/%s/%s", async (provider, network, kind) => {
    state.provider = provider;
    Object.assign(state.row, { provider, network, interaction_kind: kind });
    expect(checkDirectReplySupport(provider, network, kind).supported).toBe(false);
    await expect(replyToMarketingInteraction(request)).rejects.toMatchObject({
      status: 422, code: "marketing_reply_not_supported",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(state.updates).toEqual([]);
  });

  it.each([
    ["facebook", "dm", { conversationId: "conversation" }, "conversations/conversation/messages"],
    ["googlebusiness", "review", {}, "reviews/comment/reply"],
  ] as const)("envia pela operação correta para %s/%s", async (network, kind, context, endpoint) => {
    Object.assign(state.row, { network, interaction_kind: kind, reply_context: context });
    expect(checkDirectReplySupport("Zernio", network, kind).supported).toBe(true);
    await expect(replyToMarketingInteraction(request)).resolves.toMatchObject({ reply_dispatch_status: "sent" });
    expect(fetch).toHaveBeenCalledWith(`https://zernio.com/api/v1/inbox/${endpoint}`, expect.objectContaining({ method: "POST" }));
  });

  it("não publica um comentário solto quando o identificador da resposta está ausente", async () => {
    state.row.external_interaction_id = "";
    await expect(replyToMarketingInteraction(request)).rejects.toMatchObject({ status: 422 });
    expect(fetch).not.toHaveBeenCalled();
    expect(state.updates).toEqual([]);
  });
});
