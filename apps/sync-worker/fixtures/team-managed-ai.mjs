import assert from 'node:assert/strict';

export function localManagedAI() {
  const charged = [],executions = [];
  const managedAI = {
    async billing(request, Response) {
      const key = request.headers.get('Idempotency-Key');
      if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
        return Response.json({error:{code:'INVALID_REQUEST'}}, {status:400});
      }
      const body = await request.json();
      const action = new URL(request.url).pathname.split('/').at(-1);
      assert.equal(request.headers.get('X-Molis-Internal-Secret'),'fixture-billing-secret');
      assert.equal(request.headers.get('Authorization'),null);
      charged.push([action,body.actorUserId]);
      return Response.json({data:{hold:{id:body.referenceId,referenceId:body.referenceId,reserved:action === 'holds' ? '2' : '0'}}},
        {status:action === 'holds' ? 201 : 200});
    },
    async inference(request, Response) {
      if (new URL(request.url).pathname === '/quote') return Response.json({amount:'2'});
      const body = await request.json();
      executions.push(body.prompt);
      if (body.prompt === 'unavailable') return Response.json({}, {status:503});
      return Response.json({text:'answer '+body.prompt,segments:[{amount:'2',occurredAt:Date.now()}]});
    },
  };
  return {charged, executions, managedAI};
}
