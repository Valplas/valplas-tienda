'use client';

import { useState, useEffect } from 'react';
import { useRequireAuth } from '@/hooks/use-require-auth';
import { UserRole } from '@/types';
import { Category } from '@/types';
import {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory
} from '@/lib/services/categories.service';
import { CategoryTreeItem } from '@/components/admin/category-tree-item';
import { CategoryForm } from '@/components/admin/category-form';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { DeleteConfirmModal } from '@/components/ui/delete-confirm-modal';
import { Skeleton } from '@/components/ui/skeleton';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { buildTree, type TreeNode } from '@/lib/utils/tree';
import { type CategoryFormData } from '@/lib/validations/category';

export default function CategoriasPage() {
  const { user, isLoading: authLoading } = useRequireAuth({
    allowedRoles: [UserRole.OWNER, UserRole.ADMIN]
  });
  const [categories, setCategories] = useState<Category[]>([]);
  const [tree, setTree] = useState<TreeNode<Category>[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<Category | undefined>(undefined);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [categoryToDelete, setCategoryToDelete] = useState<Category | null>(null);

  // Load categories
  const loadCategories = async () => {
    setIsLoading(true);
    try {
      // Con inactivas: si no, al desactivar una categoría desaparece y no se puede reactivar
      const data = await getCategories({ includeInactive: true });
      setCategories(data);

      // Build tree
      const treeData = buildTree(data);
      setTree(treeData);
    } catch (error) {
      toast.error('Error al cargar categorías');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadCategories();
  }, []);

  // Handle create
  const handleCreate = () => {
    setSelectedCategory(undefined);
    setSheetOpen(true);
  };

  // Handle edit
  const handleEdit = (category: Category) => {
    setSelectedCategory(category);
    setSheetOpen(true);
  };

  // Handle delete click
  const handleDeleteClick = (category: Category) => {
    setCategoryToDelete(category);
    setDeleteDialogOpen(true);
  };

  // Handle delete confirm
  const handleDeleteConfirm = async () => {
    if (!categoryToDelete) return;

    try {
      await deleteCategory(categoryToDelete.id);
      toast.success('Categoría eliminada correctamente');
      setDeleteDialogOpen(false);
      loadCategories();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al eliminar categoría';
      toast.error(message);
    }
  };

  // Handle form submit
  const handleSubmit = async (data: CategoryFormData) => {
    setIsSubmitting(true);
    try {
      const payload = {
        name: data.name,
        slug: data.slug,
        parentId: data.parentId,
        isActive: data.isActive,
        displayOrder: data.displayOrder,
        description: data.description || null,
        imageUrl: data.imageUrl || null,
        // Los tags solo llegan si hay sesión admin; si faltan, no se pisan
        ...(!selectedCategory || selectedCategory.tags !== undefined ? { tags: data.tags } : {})
      };

      if (selectedCategory) {
        await updateCategory(selectedCategory.id, payload);
        toast.success('Categoría actualizada correctamente');
      } else {
        await createCategory(payload);
        toast.success('Categoría creada correctamente');
      }
      setSheetOpen(false);
      loadCategories();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al guardar categoría';
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (authLoading || !user) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Categorías</h1>
          <p className="text-muted-foreground">Gestión de categorías de productos (jerárquica)</p>
        </div>
        <Button onClick={handleCreate}>
          <Plus className="mr-2 h-4 w-4" />
          Nueva Categoría
        </Button>
      </div>

      {/* Tree View */}
      <div className="rounded-lg border bg-card">
        <div className="p-4 border-b bg-muted/50">
          <div className="flex items-center justify-between text-sm font-medium">
            <div className="flex items-center gap-2">
              <span>Categoría</span>
            </div>
            <div className="flex items-center gap-8 pr-24">
              <span className="w-8 text-center">Orden</span>
            </div>
          </div>
        </div>

        <div className="p-2">
          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : tree.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground">
              No hay categorías. Crea la primera categoría para comenzar.
            </div>
          ) : (
            <div className="space-y-1">
              {tree.map((node) => (
                <CategoryTreeItem
                  key={node.item.id}
                  node={node}
                  productCounts={{}}
                  onEdit={handleEdit}
                  onDelete={handleDeleteClick}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Form Sheet */}
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="sm:max-w-[540px] overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{selectedCategory ? 'Editar Categoría' : 'Nueva Categoría'}</SheetTitle>
          </SheetHeader>
          <div className="mt-6">
            <CategoryForm
              category={selectedCategory}
              allCategories={categories}
              onSubmit={handleSubmit}
              onCancel={() => setSheetOpen(false)}
              isLoading={isSubmitting}
            />
          </div>
        </SheetContent>
      </Sheet>

      {/* Delete Confirmation Modal */}
      {categoryToDelete && (
        <DeleteConfirmModal
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          items={[{ id: categoryToDelete.id, name: categoryToDelete.name }]}
          onConfirm={handleDeleteConfirm}
          itemType="categoría"
          countdownSeconds={3}
        />
      )}
    </div>
  );
}
