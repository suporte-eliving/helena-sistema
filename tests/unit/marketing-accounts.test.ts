import { describe, it, expect, vi, afterEach } from 'vitest';
import { authorized, safeConnection, accessSchema, type MarketingConnection } from '@/lib/channels/marketing/model';
import { discoverDestinations } from '@/lib/channels/marketing/providers';
const request=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/channels/social/client',()=>({socialRequest:request}));
const c:MarketingConnection={id:'11111111-1111-4111-8111-111111111111',label:'Conta',provider:'zernio',encryptedKey:'secret',fingerprint:'hash',last4:'1234',enabled:true,access:{mode:'selected',organizationIds:['22222222-2222-4222-8222-222222222222']},syncedAt:'2026-11-11',destinations:[]};
afterEach(()=>{vi.unstubAllGlobals();request.mockReset();});
describe('Marketing: múltiplas contas e isolamento',()=>{
 it('empresa não autorizada não recebe conexão',()=>{expect(authorized(c,c.access.organizationIds[0]!)).toBe(true);expect(authorized(c,'outra')).toBe(false);});
 it('revogação desabilita até acesso global',()=>expect(authorized({...c,enabled:false,access:{mode:'all',organizationIds:[]}},'outra')).toBe(false));
 it('seleção vazia é recusada',()=>expect(accessSchema.safeParse({mode:'selected',organizationIds:[]}).success).toBe(false));
 it('não serializa cifra ou fingerprint para o cliente',()=>{const safe=safeConnection(c);expect(safe).not.toHaveProperty('encryptedKey');expect(safe).not.toHaveProperty('fingerprint');});
 it('consulta todas as páginas Zernio e remove repetição por ID',async()=>{const account={_id:'a',platform:'instagram',username:'marca',isActive:true,profileId:'perfil'};request.mockResolvedValueOnce({accounts:[account],pagination:{nextCursor:'next'}}).mockResolvedValueOnce({accounts:[account,{...account,_id:'b'}]});expect(await discoverDestinations('zernio','test')).toHaveLength(2);expect(request.mock.calls[1]?.[1]).toContain('cursor=next');});
 it('detecta paginação circular sem entregar lista parcial',async()=>{request.mockResolvedValue({accounts:[],pagination:{nextCursor:'same'}});await expect(discoverDestinations('zernio','test')).rejects.toThrow('repetiu');});
 it('Maton usa origem fixa e omite links de autorização e apps alheios',async()=>{const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({connections:[{connection_id:'social',app:'youtube',status:'ACTIVE',url:'sensitive'},{connection_id:'mail',app:'gmail',status:'ACTIVE'}]})});vi.stubGlobal('fetch',fetcher);const result=await discoverDestinations('maton','test');expect(result).toHaveLength(1);expect(JSON.stringify(result)).not.toContain('sensitive');expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.maton.ai/connections');expect(fetcher.mock.calls[0]?.[1].redirect).toBe('error');});
 it('erro de autenticação não persiste nem expõe resposta do provedor',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:401}));await expect(discoverDestinations('maton','test')).rejects.toThrow('HTTP 401');});
});
