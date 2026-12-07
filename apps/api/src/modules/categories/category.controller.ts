import type { Request, Response, NextFunction } from 'express';
import * as categoryService from './category.service.js';
import { ApiResponseBuilder as ApiResponse } from '../../shared/utils/api-response.js';

/** Rutas públicas con auth opcional: los tags solo se devuelven a admin/owner. */
function canSeeTags(req: Request): boolean {
  return req.user?.role === 'admin' || req.user?.role === 'owner';
}

export async function listCategories(req: Request, res: Response, next: NextFunction) {
  try {
    const isAdmin = canSeeTags(req);
    // Las inactivas solo para admin/owner que las pide: el sitio público nunca las ve,
    // aunque el usuario logueado sea admin.
    const includeInactive = isAdmin && req.query.include_inactive === 'true';
    const categories = await categoryService.listCategories(isAdmin, includeInactive);
    return res.json(ApiResponse.success({ categories }));
  } catch (error) {
    next(error);
  }
}

export async function getCategoryById(req: Request, res: Response, next: NextFunction) {
  try {
    const category = await categoryService.getCategoryById(
      req.params.id as string,
      canSeeTags(req)
    );
    return res.json(ApiResponse.success({ category }));
  } catch (error) {
    next(error);
  }
}

export async function createCategory(req: Request, res: Response, next: NextFunction) {
  try {
    const category = await categoryService.createCategory(req.body);
    return res.status(201).json(ApiResponse.success({ category }));
  } catch (error) {
    next(error);
  }
}

export async function updateCategory(req: Request, res: Response, next: NextFunction) {
  try {
    const category = await categoryService.updateCategory(
      req.params.id as string as string,
      req.body
    );
    return res.json(ApiResponse.success({ category }));
  } catch (error) {
    next(error);
  }
}

export async function deleteCategory(req: Request, res: Response, next: NextFunction) {
  try {
    await categoryService.deleteCategory(req.params.id as string as string);
    return res.json(ApiResponse.success({ message: 'Categoría eliminada exitosamente' }));
  } catch (error) {
    next(error);
  }
}

export async function reorderCategories(req: Request, res: Response, next: NextFunction) {
  try {
    await categoryService.reorderCategories(req.body.categories);
    return res.json(ApiResponse.success({ message: 'Categorías reordenadas exitosamente' }));
  } catch (error) {
    next(error);
  }
}
