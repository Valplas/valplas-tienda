// Adapter de Andreani: lo específico del transportista (contrato, localidad, sucursales, pre-envío
// idempotente por idPedido, cancelación asíncrona). Usa getAndreaniClient() como único punto de
// acceso al cliente, así los tests lo reemplazan con vi.mock.

import { AppError } from '../../../../shared/middleware/error.middleware.js';
import {
  getAndreaniClient,
  isAndreaniEnabled
} from '../../../../infrastructure/external/andreani/index.js';
import {
  andreaniConfigWarnings,
  getAndreaniConfig,
  validateAndreaniConfig
} from '../../../../infrastructure/external/andreani/config.js';
import { AndreaniError, isRetryable } from '../../../../infrastructure/external/andreani/errors.js';
import {
  findBranchById,
  findPickupBranches
} from '../../../../infrastructure/external/andreani/branches.js';
import { resolveLocalidad } from '../../../../infrastructure/external/andreani/localities.js';
import type {
  AndreaniCreateOrderRequest,
  AndreaniOrderResponse
} from '../../../../infrastructure/external/andreani/types.js';
import { channelFor, computePackages, pickContract } from '../../packages.js';
import type { BranchSnapshot, ShipmentChannel, ShipmentPackage } from '../../shipment.types.js';
import type {
  CarrierAdapter,
  CarrierField,
  CarrierOrderContext,
  CarrierPreview,
  CreateOutcome
} from '../types.js';
import { mapAndreaniEvent, parseAndreaniDate, traceToEventInput } from './events.js';
import { buildCreateOrderRequest } from './request-mapper.js';

export const ANDREANI_CODE = 'andreani';

/** Error de Andreani al consultar (sucursales, localidades, rótulo...) como AppError 502. */
function unavailable(e: AndreaniError): AppError {
  return new AppError(
    'CARRIER_UNAVAILABLE',
    'No se pudo comunicar con Andreani, probá de nuevo en unos minutos',
    502,
    { carrier: ANDREANI_CODE, code: e.code }
  );
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AndreaniError) throw unavailable(e);
    throw e;
  }
}

/** Estado que empieza con "Cread" -> created, "Rechaz" -> rejected, cualquier otro -> pending. */
export function classifyEstado(
  estado: string | null | undefined
): 'created' | 'rejected' | 'pending' {
  const s = (estado ?? '').trim().toLowerCase();
  if (s.startsWith('cread')) return 'created';
  if (s.startsWith('rechaz')) return 'rejected';
  return 'pending';
}

function parseEstimated(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  try {
    return parseAndreaniDate(s.includes('T') ? s : `${s}T00:00:00`);
  } catch {
    return undefined;
  }
}

/** Respuesta de alta/consulta de una orden de envío de Andreani, normalizada. */
export function toAndreaniOutcome(body: AndreaniOrderResponse): CreateOutcome {
  return {
    status: classifyEstado(body.estado),
    trackingNumber: body.bultos?.[0]?.numeroDeEnvio ?? null,
    groupNumber: body.agrupadorDeBultos ?? null,
    labelUrl: body.etiquetasPorAgrupador ?? null,
    carrierState: body.estado,
    estimatedDeliveryAt: parseEstimated(body.fechaEstimadaDeEntrega),
    raw: body
  };
}

interface PackagePlan {
  packages: ShipmentPackage[];
  totalKg: number;
  totalVolumeCm3: number;
  channel: ShipmentChannel;
  warnings: string[];
}

function planPackages(ctx: CarrierOrderContext): PackagePlan {
  if (ctx.packages) {
    const packages = ctx.packages;
    const round2 = (n: number): number => Math.round(n * 100) / 100;
    return {
      packages,
      totalKg: round2(packages.reduce((a, p) => a + p.kilos, 0)),
      totalVolumeCm3: round2(packages.reduce((a, p) => a + p.volumeCm3, 0)),
      channel: channelFor(packages),
      warnings: []
    };
  }
  return computePackages(ctx.lines, ctx.subtotal, getAndreaniConfig().defaults);
}

function branchSnapshotFromOrder(ctx: CarrierOrderContext): BranchSnapshot | null {
  const b = ctx.order.pickup_branch as Partial<BranchSnapshot> | null;
  return b && typeof b.id === 'string' ? (b as BranchSnapshot) : null;
}

async function preview(ctx: CarrierOrderContext): Promise<CarrierPreview> {
  const cfg = getAndreaniConfig();
  const enabled = isAndreaniEnabled();
  const errors: string[] = [];
  const fields: CarrierField[] = [];

  let plan: PackagePlan = {
    packages: [],
    totalKg: 0,
    totalVolumeCm3: 0,
    channel: 'B2C',
    warnings: []
  };
  try {
    plan = planPackages(ctx);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    errors.push(e.message);
  }
  const warnings = [...plan.warnings];

  if (plan.packages.length > 0) {
    let contract: string | null = null;
    let contractError: string | null = null;
    try {
      contract = pickContract(ctx.serviceType, plan.channel, cfg.contracts) || null;
      if (!contract) contractError = 'No hay contrato Andreani configurado para este envío';
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      contractError = e.message;
    }
    if (contractError) errors.push(contractError);
    fields.push(
      { key: 'channel', label: 'Canal', type: 'info', value: plan.channel },
      { key: 'contract', label: 'Contrato', type: 'info', value: contract, error: contractError }
    );
  }

  let destinationBranch: BranchSnapshot | null = null;
  if (ctx.serviceType === 'branch_pickup') {
    const snapshot = branchSnapshotFromOrder(ctx);
    const branchId = ctx.branchId ?? snapshot?.id;
    if (!branchId) {
      errors.push('Elegí una sucursal Andreani');
    } else {
      destinationBranch =
        snapshot?.id === branchId
          ? snapshot
          : enabled
            ? await guarded(() => findBranchById(branchId))
            : null;
      if (!destinationBranch && enabled) {
        errors.push('La sucursal de Andreani elegida no existe o no admite entregas');
      }
    }
  } else if (!ctx.address) {
    errors.push('El pedido no tiene dirección de entrega: elegí retiro en sucursal Andreani');
  } else if (enabled) {
    const override = ctx.fields.localidad?.trim() || null;
    let resolved: string | null = null;
    let candidates: string[] = [];
    try {
      const r = await resolveLocalidad(ctx.address.postcode, ctx.address.city);
      resolved = r.localidad;
      candidates = r.candidates;
      if (!r.localidad && !override) {
        warnings.push('No se pudo determinar la localidad; elegila manualmente');
      }
    } catch (e) {
      if (!(e instanceof AndreaniError)) throw e;
      warnings.push('No se pudo consultar las localidades de Andreani');
    }
    fields.push({
      key: 'localidad',
      label: 'Localidad Andreani',
      type: candidates.length > 0 ? 'select' : 'text',
      value: override ?? resolved,
      options: candidates.map((c) => ({ value: c, label: c })),
      // Solo obligatoria si es ambigua: sin candidatos el alta la vuelve a resolver.
      required: !resolved && candidates.length > 0
    });
  }

  return {
    packages: plan.packages,
    totalKg: plan.totalKg,
    totalVolumeCm3: plan.totalVolumeCm3,
    destinationBranch,
    fields,
    warnings,
    errors
  };
}

async function prepareCreate(ctx: CarrierOrderContext) {
  const cfg = getAndreaniConfig();
  const { serviceType, address } = ctx;

  let destinationBranch: BranchSnapshot | null = null;
  let localidad: string | null = null;
  if (serviceType === 'branch_pickup') {
    const branchId = ctx.branchId ?? branchSnapshotFromOrder(ctx)?.id;
    destinationBranch = branchId ? await guarded(() => findBranchById(branchId)) : null;
    if (!destinationBranch) {
      throw new AppError(
        'SHIPMENT_BRANCH_INVALID',
        'La sucursal de Andreani elegida no existe o no admite entregas',
        422
      );
    }
  } else {
    if (!address) {
      throw new AppError(
        'ORDER_ADDRESS_REQUIRED',
        'El pedido no tiene dirección de entrega para un envío a domicilio',
        422
      );
    }
    localidad = ctx.fields.localidad?.trim() || null;
    if (!localidad) {
      const r = await guarded(() => resolveLocalidad(address.postcode, address.city));
      if (!r.localidad) {
        throw new AppError(
          'SHIPMENT_LOCALIDAD_REQUIRED',
          'No se pudo determinar la localidad de Andreani para el código postal; elegila manualmente',
          422,
          r.candidates
        );
      }
      localidad = r.localidad;
    }
  }

  const { packages } = planPackages(ctx);
  const channel = channelFor(packages);
  const contract = pickContract(serviceType, channel, cfg.contracts);
  if (!contract) {
    throw new AppError(
      'ANDREANI_CONTRACT_NOT_CONFIGURED',
      'No hay contrato Andreani configurado para este tipo de envío',
      422
    );
  }

  return {
    contract,
    channel,
    packages,
    destinationBranch,
    localidad,
    buildRequest: (shipmentId: string): AndreaniCreateOrderRequest =>
      buildCreateOrderRequest({
        shipmentId,
        orderNumber: ctx.order.order_number,
        contract,
        channel,
        serviceType,
        originBranchId: cfg.originBranchId,
        sender: cfg.sender,
        recipient: ctx.recipient,
        address:
          address && localidad
            ? {
                street: address.street,
                number: address.number,
                floor: address.floor,
                apartment: address.apartment,
                postcode: address.postcode,
                localidad
              }
            : null,
        destinationBranch,
        packages
      })
  };
}

export const andreaniAdapter: CarrierAdapter = {
  code: ANDREANI_CODE,
  envKey: 'ANDREANI_MODE',
  envMode: () => getAndreaniConfig().mode,
  envEnabled: () => isAndreaniEnabled(),
  capabilities: {
    serviceTypes: ['home_delivery', 'branch_pickup'],
    maxPackages: null,
    idempotentCreate: true,
    asyncCancel: true,
    labels: true,
    tracking: true,
    pickupBranches: true,
    autoCreate: true,
    quote: false
  },

  preview,
  prepareCreate,

  async createOrder(payload) {
    const result = await getAndreaniClient().createOrder(payload as AndreaniCreateOrderRequest);
    return toAndreaniOutcome(result.body);
  },

  async getOrderStatus(s) {
    if (!s.tracking_number) throw new Error(`Envío ${s.id} sin número de envío`);
    return toAndreaniOutcome(await getAndreaniClient().getOrder(s.tracking_number));
  },

  async getEvents(s) {
    if (!s.tracking_number) return [];
    try {
      return (await getAndreaniClient().getTraces(s.tracking_number)).map(traceToEventInput);
    } catch (e) {
      // Sin trazas todavía: no es un error, solo se reprograma.
      if (e instanceof AndreaniError && e.code === 'NOT_FOUND') return [];
      throw e;
    }
  },

  mapEvent: mapAndreaniEvent,

  async cancel(s) {
    if (!s.tracking_number || !s.contract) {
      throw new AppError(
        'SHIPMENT_NOT_CANCELLABLE',
        'El envío no tiene número o contrato de Andreani',
        409
      );
    }
    await getAndreaniClient().cancelShipment({
      contract: s.contract,
      trackingNumber: s.tracking_number
    });
    return 'cancelling';
  },

  async getCancellation(s) {
    const answer = await getAndreaniClient().getCancellation(s.tracking_number ?? '');
    const state = (answer.state ?? '').trim().toLowerCase();
    return {
      state: state.startsWith('acept')
        ? 'accepted'
        : state.startsWith('rechaz')
          ? 'rejected'
          : 'pending',
      carrierState: answer.state ?? null,
      reason: answer.razon ?? null
    };
  },

  async getLabel(s) {
    const id = s.group_number ?? s.tracking_number;
    if (!id) throw new Error(`Envío ${s.id} sin número para la etiqueta`);
    return getAndreaniClient().getLabel(id, 'pdf');
  },

  findPickupBranches: ({ postcode, limit }) => findPickupBranches(postcode, limit),

  isCarrierError: (e) => e instanceof AndreaniError,
  isRetryable: (e) => isRetryable(e),

  describeCreateRejection(e) {
    const err = e as AndreaniError;
    const fieldErrors = err.fieldErrors ?? [];
    const detail =
      fieldErrors.length > 0 ? fieldErrors.map((f) => f.message).join('; ') : err.message;
    return {
      detail,
      error: new AppError(
        'ANDREANI_VALIDATION',
        `Andreani rechazó el envío: ${detail}`,
        422,
        fieldErrors
      )
    };
  },

  describeCancelRejection: (e) =>
    `Andreani no permite cancelar este envío: ${e instanceof Error ? e.message : String(e)}`,

  trackingUrl(trackingNumber) {
    const template = getAndreaniConfig().trackingUrlTemplate;
    return template ? template.replace('{tracking}', encodeURIComponent(trackingNumber)) : null;
  },

  expireAfterDays: 30,
  autoCreateEnabled: () => getAndreaniConfig().autoCreate,

  validateConfig(isProduction) {
    const cfg = getAndreaniConfig();
    return {
      errors: validateAndreaniConfig(cfg, isProduction),
      warnings: andreaniConfigWarnings(cfg, isProduction)
    };
  }
};
