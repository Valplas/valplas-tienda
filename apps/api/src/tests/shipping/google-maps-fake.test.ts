// Prueba que el mock global de setup.ts y el fake importado por los tests son la misma instancia.

import { describe, it, expect } from 'vitest';
import { drivingDistanceMeters } from '../../infrastructure/external/google-maps/index.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';

describe('google maps fake global', () => {
  it('index.js está mockeado con la misma instancia del fake', async () => {
    googleMapsFake.setDistance(1234);
    expect(await drivingDistanceMeters('a', 'b')).toBe(1234);
    expect(googleMapsFake.lastRoute).toEqual({ origin: 'a', destination: 'b' });
    expect(googleMapsFake.calls.route).toBe(1);
  });

  it('reset corre entre tests', () => {
    expect(googleMapsFake.lastRoute).toBeNull();
    expect(googleMapsFake.calls.route).toBe(0);
  });
});
