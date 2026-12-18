import { Router, type IRouter } from "express";
import healthRouter from "./health";
import applicationRouter from "./application";
import branchesRouter from "./branches";
import customersRouter from "./customers";
import ordersRouter from "./orders";
import projectBoardRouter from "./project-board";
import designerTasksRouter from "./designer-tasks";
import designerWorkflowRouter from "./designer-workflow";
import orderItemsRouter from "./order-items";
import prepressRouter from "./prepress";
import pushRouter from "./push";
import storageRouter from "./storage";
import staffCatalogsRouter from "./staff-catalogs";
import usersRouter from "./users";

const router: IRouter = Router();

router.use(healthRouter);
router.use(applicationRouter);
router.use(branchesRouter);
router.use(customersRouter);
router.use(staffCatalogsRouter);
router.use(usersRouter);
router.use(designerTasksRouter);
router.use(designerWorkflowRouter);
router.use(projectBoardRouter);
router.use(ordersRouter);
router.use(orderItemsRouter);
router.use(prepressRouter);
router.use(pushRouter);
router.use(storageRouter);

export default router;
