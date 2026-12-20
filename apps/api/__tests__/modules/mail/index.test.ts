import { initializeMail, isMailEnabled, sendMail } from '../../../src/modules/mail';

it('distinguishes startup configuration states and sends through the shared mail module', async () => {
  const message = {
    to: 'test@example.test',
    subject: 'Invoice',
    text: 'INV-1',
    html: '<p>INV-1</p>',
  };
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ success: true, data: { reference_id: 'test-id' } }));

  try {
    expect(() => isMailEnabled()).toThrow('Mail module has not been initialized.');
    initializeMail(undefined);
    expect(isMailEnabled()).toBe(false);
    await expect(sendMail(message)).rejects.toThrow('Email delivery is not configured.');
    expect(fetchMock).not.toHaveBeenCalled();

    initializeMail({
      sendingKey: 'test-key',
      fromEmail: 'mail@example.test',
      fromName: 'SellerDesk',
    });
    expect(isMailEnabled()).toBe(true);
    await sendMail(message);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://smtp.maileroo.com/api/v2/emails',
      expect.objectContaining({
        method: 'POST',
        headers: { 'X-Api-Key': 'test-key', 'Content-Type': 'application/json' },
      })
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        from: { address: 'mail@example.test', display_name: 'SellerDesk' },
        to: [{ address: message.to }],
        subject: message.subject,
        plain: message.text,
        html: message.html,
      })
    );
    fetchMock.mockResolvedValueOnce(new Response('invalid JSON'));
    await expect(sendMail(message)).rejects.toThrow('Maileroo HTTP 200 (unexpected response)');

    // Simulate a deadline expiring after headers arrive but before the body is complete.
    const controller = new AbortController();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
    try {
      const response = new Response();
      jest.spyOn(response, 'json').mockImplementationOnce(async () => {
        controller.abort();
        throw new Error('body interrupted');
      });
      fetchMock.mockResolvedValueOnce(response);
      await expect(sendMail(message)).rejects.toThrow('Maileroo timeout');
    } finally {
      timeout.mockRestore();
    }
    for (const result of [{ success: false }, { success: true, data: {} }]) {
      fetchMock.mockResolvedValueOnce(Response.json(result));
      await expect(sendMail(message)).rejects.toThrow('Maileroo HTTP 200 (unexpected response)');
    }
    fetchMock.mockResolvedValueOnce(
      Response.json({ message: 'Unverified domain for mail@example.test 123456' }, { status: 403 })
    );
    await expect(sendMail(message)).rejects.toMatchObject({
      message: 'Maileroo HTTP 403 (sender or domain)',
    });
  } finally {
    fetchMock.mockRestore();
  }
});

it('skips undeliverable recipients without calling the sender', async () => {
  const fetchMock = jest.spyOn(globalThis, 'fetch');

  try {
    initializeMail({
      sendingKey: 'test-key',
      fromEmail: 'mail@example.test',
      fromName: 'SellerDesk',
    });
    await sendMail({
      to: '123+abc@facebook.invalid',
      subject: 'Verification',
      text: 'Test',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    fetchMock.mockRestore();
  }
});
