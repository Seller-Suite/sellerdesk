import { initializeMail, isMailEnabled, sendMail } from '../../../src/modules/mail';

it('distinguishes startup configuration states and sends through the shared mail module', async () => {
  const message = {
    workflow: 'invoice-ready',
    recipient: { id: 'customer-1', email: 'test@example.test' },
    payload: { invoiceNumber: 'INV-1' },
  };
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ data: { acknowledged: true, status: 'processed' } }));

  try {
    expect(() => isMailEnabled()).toThrow('Mail module has not been initialized.');
    initializeMail(undefined);
    expect(isMailEnabled()).toBe(false);
    await expect(sendMail(message)).rejects.toThrow('Email delivery is not configured.');
    expect(fetchMock).not.toHaveBeenCalled();

    initializeMail('test-key');
    expect(isMailEnabled()).toBe(true);
    await sendMail(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        name: message.workflow,
        to: { subscriberId: message.recipient.id, email: message.recipient.email },
        payload: message.payload,
      })
    );
  } finally {
    fetchMock.mockRestore();
  }
});

it('skips undeliverable recipients without calling the sender', async () => {
  const fetchMock = jest.spyOn(globalThis, 'fetch');

  try {
    initializeMail('test-key');
    await sendMail({
      workflow: 'verification',
      recipient: { id: 'user-1', email: '123+abc@facebook.invalid' },
      payload: {},
    });
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    fetchMock.mockRestore();
  }
});
