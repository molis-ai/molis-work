import assert from 'node:assert/strict';

export function localManagedAI() {
  const charged = [],executions = [];
  const holdView = (id, body, {reserved = '1000000', settled = '0', released = '0', renewCount = 0} = {}) => ({
    id, referenceId:body.referenceId, reserved, settled, released,
    expiresAt:body.expiresAt ?? body.occurredAt + 180000, renewCount,
  });
  const managedAI = {
    async billing(request, Response) {
      const key = request.headers.get('Idempotency-Key');
      if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
        return Response.json({error:{code:'INVALID_REQUEST'}}, {status:400});
      }
      const body = await request.json();
      const path = new URL(request.url).pathname;
      const action = path.split('/').at(-1);
      assert.equal(request.headers.get('X-Molis-Internal-Secret'),'fixture-billing-secret');
      assert.equal(request.headers.get('Authorization'),null);
      charged.push([action,body.actorUserId]);
      if (action === 'holds') {
        assert.equal(typeof body.amount,'string');
        assert.match(body.amount,/^(?:0|[1-9][0-9]*)$/u);
        return Response.json({data:{hold:holdView(body.referenceId,body,{reserved:body.amount})}},{status:201});
      }
      if (action === 'renew') {
        const holdId = decodeURIComponent(path.split('/').at(-2));
        const sequence = Number(key.split('.').at(-1));
        assert.ok(Number.isSafeInteger(sequence) && sequence >= 1 && sequence <= 15);
        return Response.json({data:{hold:holdView(holdId,body,{renewCount:sequence})}},{status:200});
      }
      if (action === 'settle') {
        const holdId = decodeURIComponent(path.split('/').at(-2));
        assert.equal(body.mode,'CAP_TO_HOLD');
        assert.equal(typeof body.requestedUnits,'string');
        assert.match(body.requestedUnits,/^(?:0|[1-9][0-9]*)$/u);
        assert.ok(body.procurement && typeof body.procurement === 'object');
        const requested = BigInt(body.requestedUnits);
        const reserved = 1000000n;
        const billed = requested < reserved ? requested : reserved;
        const released = reserved - billed;
        return Response.json({data:{hold:holdView(holdId,body,{reserved:'0',
          settled:billed.toString(),released:released.toString()}),
          procurement:body.procurement, reconciled:false}},{status:200});
      }
      return Response.json({error:{code:'NOT_FOUND'}},{status:404});
    },
    async inference(request, Response) {
      if (new URL(request.url).pathname === '/quote') {
        const body = await request.json();
        const requested = Number.isSafeInteger(body.maxOutputTokens) && body.maxOutputTokens > 0
          ? body.maxOutputTokens : 16384;
        const light = ['assistant.work-title','memory.extractor','memory.compactor',
          'computer.action-risk','ending.review','date.parse'].includes(body.promptId);
        const cappedMaxOutput = light ? Math.min(requested, 4096) : Math.min(requested, 32768);
        return Response.json({amount:'1000000', cappedMaxOutput, pricingVersion:'v2026.12', model:'molis/deepseek-flash'});
      }
      const body = await request.json();
      executions.push(body.prompt);
      if (body.prompt === 'unavailable') return Response.json({}, {status:503});
      return Response.json({
        text:'answer '+body.prompt,
        upstreamRequestId:'inf_'+body.prompt,
        usage:{prompt_tokens:10,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:10,completion_tokens:1},
      });
    },
  };
  return {charged, executions, managedAI};
}
