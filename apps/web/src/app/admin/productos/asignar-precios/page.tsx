'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRequireAuth } from '@/hooks/use-require-auth';
import { UserRole } from '@/types';
import { getCategories, getBrands, getPriceLists } from '@/services';
import type { Category, Brand, PriceList } from '@/types';
import { WebBulkAssignment } from '@/components/admin/bulk-assign/web-bulk-assignment';
import { BotBulkAssignment } from '@/components/admin/bulk-assign/bot-bulk-assignment';

export default function BulkPriceAssignmentPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useRequireAuth({
    allowedRoles: [UserRole.OWNER, UserRole.ADMIN]
  });

  const [categories, setCategories] = useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      setIsLoadingData(true);
      try {
        const [cats, brs, pls] = await Promise.all([
          getCategories(),
          getBrands(),
          getPriceLists({ isActive: true, limit: 100 })
        ]);
        setCategories(cats);
        setBrands(brs);
        if (pls.success && pls.data) setPriceLists(pls.data.priceLists);
      } catch {
        toast.error('Error al cargar datos');
      } finally {
        setIsLoadingData(false);
      }
    };
    loadData();
  }, []);

  if (authLoading || !user) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => router.push('/admin/productos')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Asignar a todos</h1>
          <p className="text-muted-foreground mt-1">
            Asigná listas de precio a múltiples productos de una vez
          </p>
        </div>
      </div>

      {isLoadingData ? (
        <div className="text-sm text-muted-foreground">Cargando datos...</div>
      ) : (
        <Tabs defaultValue="web" className="space-y-6">
          <TabsList>
            <TabsTrigger value="web">Web</TabsTrigger>
            <TabsTrigger value="bot">Bot WhatsApp</TabsTrigger>
          </TabsList>
          <TabsContent value="web">
            <WebBulkAssignment categories={categories} brands={brands} priceLists={priceLists} />
          </TabsContent>
          <TabsContent value="bot">
            <BotBulkAssignment categories={categories} brands={brands} priceLists={priceLists} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
