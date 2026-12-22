import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { WinOrderTrackingStatusDto } from './tracking-status.dto';

describe('WinOrderTrackingStatusDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: WinOrderTrackingStatusDto,
  };

  it('accepts the observed WinOrder 2026 SAVED callback fields', async () => {
    await expect(
      pipe.transform(
        {
          OrdersID: 'cmxydsyz3000t07p9cwi31rrx',
          TrackingStatus: 'SAVED',
        },
        metadata,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        OrdersID: 'cmxydsyz3000t07p9cwi31rrx',
        TrackingStatus: 'SAVED',
      }),
    );
  });

  it('continues to reject arbitrary callback fields', async () => {
    await expect(
      pipe.transform(
        {
          OrdersID: 'cmxydsyz3000t07p9cwi31rrx',
          TrackingStatus: 'SAVED',
          TrackingState: 'anything',
        },
        metadata,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
