jest.mock('../services/whatsappGateway.service', () => ({ sendText: jest.fn() }));
const { sendText } = require('../services/whatsappGateway.service');
const otp = require('../services/signupOtp.service');

beforeAll(() => { delete process.env.REDIS_URL; });

test('সঠিক কোড পাস, ভুল কোড ৫ বারের পরে বন্ধ', async () => {
    sendText.mockResolvedValue({ success: true });
    expect((await otp.sendSignupOtp('01712345678')).ok).toBe(true);
    const code = sendText.mock.calls[0][0].body.match(/\d{6}/)[0];
    expect(sendText.mock.calls[0][0].to).toBe('8801712345678');
    expect((await otp.verifySignupOtp('01812345678', code)).ok).toBe(false);
    expect((await otp.verifySignupOtp('01712345678', code)).ok).toBe(true);
    for (let i = 0; i < 5; i++) await otp.verifySignupOtp('01712345678', '000000');
    expect((await otp.verifySignupOtp('01712345678', code)).status).toBe(429);
    expect((await otp.sendSignupOtp('01712345678')).status).toBe(429); // ১ মিনিটের বিরতি
});

test('পাঠাতে না পারলে সফল বলে না', async () => {
    sendText.mockResolvedValue({ success: false });
    expect((await otp.sendSignupOtp('01912345678')).status).toBe(503);
});
