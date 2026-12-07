import { eq } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  CreateDesignerCapabilityBody,
  CreateDesignerCapabilityResponse,
  CreateStaffDepartmentBody,
  CreateStaffDepartmentResponse,
  ListDesignerCapabilitiesResponse,
  ListStaffDepartmentsResponse,
  UpdateDesignerCapabilityBody,
  UpdateDesignerCapabilityParams,
  UpdateDesignerCapabilityResponse,
  UpdateStaffDepartmentBody,
  UpdateStaffDepartmentParams,
  UpdateStaffDepartmentResponse,
} from "@workspace/api-zod";
import { db, designerCapabilities, staffDepartments } from "@workspace/db";
import { requireAppUser, requireRoles } from "../lib/auth";
import { toIso } from "../lib/orderData";

const router: IRouter = Router();
const catalogReaders = ["admin", "manager"] as const;

function serializeDepartment(department: typeof staffDepartments.$inferSelect) {
  return {
    id: department.id,
    name: department.name,
    isActive: department.isActive,
    createdAt: toIso(department.createdAt),
    updatedAt: toIso(department.updatedAt),
  };
}

function serializeCapability(
  capability: typeof designerCapabilities.$inferSelect,
) {
  return {
    id: capability.id,
    name: capability.name,
    category: capability.category,
    isActive: capability.isActive,
    createdAt: toIso(capability.createdAt),
    updatedAt: toIso(capability.updatedAt),
  };
}

const cleanName = (name: string) => name.trim();

router.get(
  "/staff-departments",
  requireAppUser,
  requireRoles(...catalogReaders),
  async (_req, res): Promise<void> => {
    const records = await db
      .select()
      .from(staffDepartments)
      .orderBy(staffDepartments.name);
    res.json(ListStaffDepartmentsResponse.parse(records.map(serializeDepartment)));
  },
);

router.post(
  "/staff-departments",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const parsed = CreateStaffDepartmentBody.safeParse(req.body);
    const name = parsed.success ? cleanName(parsed.data.name) : "";
    if (!parsed.success || !name) {
      res.status(400).json({ error: "Enter a valid department name." });
      return;
    }
    try {
      const [department] = await db
        .insert(staffDepartments)
        .values({ name })
        .returning();
      res
        .status(201)
        .json(CreateStaffDepartmentResponse.parse(serializeDepartment(department)));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ error: "A department with that name already exists." });
        return;
      }
      throw error;
    }
  },
);

router.patch(
  "/staff-departments/:departmentId",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const params = UpdateStaffDepartmentParams.safeParse(req.params);
    const parsed = UpdateStaffDepartmentBody.safeParse(req.body);
    const name = parsed.success ? parsed.data.name?.trim() : undefined;
    if (
      !params.success ||
      !parsed.success ||
      !Object.keys(parsed.data).length ||
      (parsed.data.name !== undefined && !name)
    ) {
      res.status(400).json({ error: "Enter a valid department update." });
      return;
    }
    try {
      const [department] = await db
        .update(staffDepartments)
        .set({
          ...parsed.data,
          name,
          updatedAt: new Date(),
        })
        .where(eq(staffDepartments.id, params.data.departmentId))
        .returning();
      if (!department) {
        res.status(404).json({ error: "Department not found." });
        return;
      }
      res.json(
        UpdateStaffDepartmentResponse.parse(serializeDepartment(department)),
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ error: "A department with that name already exists." });
        return;
      }
      throw error;
    }
  },
);

router.get(
  "/designer-capabilities",
  requireAppUser,
  requireRoles("admin", "manager", "order_reception"),
  async (_req, res): Promise<void> => {
    const records = await db
      .select()
      .from(designerCapabilities)
      .orderBy(designerCapabilities.category, designerCapabilities.name);
    res.json(
      ListDesignerCapabilitiesResponse.parse(records.map(serializeCapability)),
    );
  },
);

router.post(
  "/designer-capabilities",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const parsed = CreateDesignerCapabilityBody.safeParse(req.body);
    const name = parsed.success ? cleanName(parsed.data.name) : "";
    if (!parsed.success || !name) {
      res.status(400).json({ error: "Enter a valid designer skill or specialization." });
      return;
    }
    try {
      const [capability] = await db
        .insert(designerCapabilities)
        .values({ name, category: parsed.data.category })
        .returning();
      res
        .status(201)
        .json(
          CreateDesignerCapabilityResponse.parse(
            serializeCapability(capability),
          ),
        );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({
          error: "A designer value with that name and category already exists.",
        });
        return;
      }
      throw error;
    }
  },
);

router.patch(
  "/designer-capabilities/:capabilityId",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const params = UpdateDesignerCapabilityParams.safeParse(req.params);
    const parsed = UpdateDesignerCapabilityBody.safeParse(req.body);
    const name = parsed.success ? parsed.data.name?.trim() : undefined;
    if (
      !params.success ||
      !parsed.success ||
      !Object.keys(parsed.data).length ||
      (parsed.data.name !== undefined && !name)
    ) {
      res.status(400).json({ error: "Enter a valid designer capability update." });
      return;
    }
    try {
      const [capability] = await db
        .update(designerCapabilities)
        .set({
          ...parsed.data,
          name,
          updatedAt: new Date(),
        })
        .where(eq(designerCapabilities.id, params.data.capabilityId))
        .returning();
      if (!capability) {
        res.status(404).json({ error: "Designer capability not found." });
        return;
      }
      res.json(
        UpdateDesignerCapabilityResponse.parse(
          serializeCapability(capability),
        ),
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({
          error: "A designer value with that name and category already exists.",
        });
        return;
      }
      throw error;
    }
  },
);

export default router;
